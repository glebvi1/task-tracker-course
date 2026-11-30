import * as v from "valibot";

import { config } from "#src/server/config.ts";
import { err, type Err, errorText, ok, type Ok } from "#src/server/result.ts";

import { audioDuration } from "./duration.ts";
import { groq } from "./groq.ts";

const DEEPGRAM_URL =
  "https://api.deepgram.com/v1/listen?model=nova-3&language=ru&smart_format=true";

const ATTEMPTS = 3;

/** Настроен ли голосовой ввод. Без ключа бот честно просит написать текстом. */
export function voiceConfigured(): boolean {
  return config.groqApiKey !== "" || config.deepgramApiKey !== "";
}

/**
 * Отказ расшифровки. `silent` — запись дошла и разобрана, но речи в ней нет (тишина, шум):
 * это не сбой, и веб показывает на него своё сообщение, а не «попробуйте ещё раз».
 */
export type Transcript = Ok<string> | (Err & { readonly silent: boolean });

/**
 * Байты аудио → текст. Не бросает: сеть и лимиты провайдера — ожидаемый исход, а не авария.
 * Перегрузку (429, 5xx) переигрываем с нарастающей паузой: одна такая минута не должна стоить
 * пользователю надиктованной задачи.
 */
export async function transcribe(
  bytes: Buffer,
  contentType: string,
  durationSec?: number,
): Promise<Transcript> {
  if (!voiceConfigured()) {
    return failure("голосовой ввод не настроен");
  }
  if (bytes.length === 0) {
    return failure("пустая аудиозапись");
  }

  const seconds = durationSec ?? (await audioDuration(bytes));
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
    return failure("не удалось определить длительность записи");
  }
  if (seconds <= 300) {
    const primary = await groq(bytes, contentType);
    if (primary.ok) {
      return primary;
    }
  }
  if (config.deepgramApiKey === "") {
    return failure("Deepgram не настроен для запасной или длинной записи");
  }

  let last = failure("Deepgram: запрос не выполнен");
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const reply = await once(bytes, contentType);
    if (reply.ok) {
      return reply;
    }
    last = { ...err(reply.error), silent: reply.silent };
    if (!reply.retry || attempt === ATTEMPTS) {
      break;
    }
    await pause(attempt * 1500);
  }
  return last;
}

function failure(error: string): Transcript {
  return { ...err(error), silent: false };
}

type Attempt =
  | Ok<string>
  | (Err & { readonly retry: boolean; readonly silent: boolean });

async function once(bytes: Buffer, contentType: string): Promise<Attempt> {
  let res: Response;
  try {
    res = await fetch(DEEPGRAM_URL, {
      method: "POST",
      headers: {
        // Именно `Token`, не `Bearer` — Deepgram другой схемы не понимает.
        Authorization: `Token ${config.deepgramApiKey}`,
        "Content-Type": contentType,
      },
      // `Buffer` не входит в тип `BodyInit` — оборачиваем в `Uint8Array`.
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e: unknown) {
    return { ...err(`Deepgram: ${errorText(e)}`), retry: true, silent: false };
  }

  if (!res.ok) {
    return {
      ...err(await failureText(res)),
      retry: retriable(res.status),
      silent: false,
    };
  }

  const body: unknown = await res.json().catch(function noJson() {
    return null;
  });
  const reply = v.safeParse(ReplySchema, body);
  if (!reply.success) {
    return {
      ...err("Deepgram вернул непонятный ответ"),
      retry: false,
      silent: false,
    };
  }

  const alternative = reply.output.results?.channels?.[0]?.alternatives?.[0];
  // `paragraphs` — та же расшифровка, но разбитая на абзацы: длинный поток на две минуты
  // читается человеком заметно легче, поэтому берём её, когда она есть.
  const text = (
    alternative?.paragraphs?.transcript ??
    alternative?.transcript ??
    ""
  ).trim();
  if (text === "") {
    return {
      ...err("Deepgram вернул пустую расшифровку"),
      retry: false,
      silent: true,
    };
  }
  return ok(text);
}

/** 429 и 5xx проходят сами; 400/401/402/403/404 — ошибка запроса или ключа, повтор не поможет. */
function retriable(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Тело ошибки Deepgram — `{err_code, err_msg, request_id}`; `request_id` нужен их поддержке. */
async function failureText(res: Response): Promise<string> {
  const body: unknown = await res.json().catch(function noJson() {
    return null;
  });
  const failure = v.safeParse(FailureSchema, body);
  if (!failure.success) {
    return `Deepgram HTTP ${String(res.status)}`;
  }
  const {
    err_code: code,
    err_msg: message,
    request_id: requestId,
  } = failure.output;
  const detail = [code, message, requestId].filter(function present(part) {
    return part !== undefined && part !== "";
  });
  return `Deepgram HTTP ${String(res.status)}: ${detail.join(" | ")}`;
}

const ReplySchema = v.object({
  results: v.optional(
    v.object({
      channels: v.optional(
        v.array(
          v.object({
            alternatives: v.optional(
              v.array(
                v.object({
                  transcript: v.optional(v.string()),
                  paragraphs: v.optional(
                    v.object({ transcript: v.optional(v.string()) }),
                  ),
                }),
              ),
            ),
          }),
        ),
      ),
    }),
  ),
});

const FailureSchema = v.object({
  err_code: v.optional(v.string()),
  err_msg: v.optional(v.string()),
  request_id: v.optional(v.string()),
});

function pause(ms: number): Promise<void> {
  return new Promise(function wait(resolve) {
    setTimeout(resolve, ms);
  });
}
