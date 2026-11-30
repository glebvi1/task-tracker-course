import assert from "node:assert/strict";

import * as v from "valibot";

import { config } from "#src/server/config.ts";
import {
  err,
  type Err,
  errorText,
  ok,
  type Ok,
  type Result,
} from "#src/server/result.ts";

import { splitMessage } from "./render.ts";

// Тонкий клиент Bot API поверх `fetch`: одному боту с пятью методами SDK не нужен, а лишняя
// зависимость в монорепозитории живёт дольше, чем причина, по которой её добавили.
//
// Наружу отдаём уже нормализованные апдейты (camelCase, только используемые поля) — бот не
// должен знать про `snake_case` и про то, что голосовое и присланный аудиофайл лежат в разных
// полях. Разбор идёт через valibot: апдейт приходит из сети, доверять его форме нельзя.

/** Лимит скачивания файла ботом — 20 МБ, дальше Telegram просто не отдаёт файл. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** `callback_data` — 1..64 байта UTF-8. Кириллица по два байта, поэтому в кнопках только ключи. */
const CALLBACK_DATA_MAX = 64;

export interface InlineButton {
  readonly text: string;
  /** Короткий ключ вида `a:<id>`; всё содержательное лежит в БД. */
  readonly data: string;
}

/** Ряды кнопок под сообщением. */
export type InlineKeyboard = readonly (readonly InlineButton[])[];

export interface Voice {
  readonly fileId: string;
  readonly mime: string;
  readonly duration: number;
}

export interface Message {
  readonly chatId: number;
  /** Кто написал. Нет у постов канала — такое сообщение владельцем считать нельзя. */
  readonly fromId?: number;
  readonly messageId: number;
  readonly text?: string;
  /** Голосовое или присланный аудиофайл — для нас это одно и то же. */
  readonly voice?: Voice;
}

export interface CallbackQuery {
  readonly id: string;
  readonly chatId: number;
  /** Кто нажал. У кнопки под чужим сообщением это не тот, кто её прислал. */
  readonly fromId?: number;
  readonly messageId: number;
  readonly data: string;
}

export interface Update {
  readonly updateId: number;
  readonly message?: Message;
  readonly callback?: CallbackQuery;
}

/**
 * Есть ли токен, чат и владелец — без них бот не поднимается, а остальной сервис работает.
 *
 * Владелец обязателен наравне с токеном: без него бот не отличит человека от человека и либо
 * слушался бы всех в чате, либо не слушался никого. Первое — дыра, второе — молчаливая поломка,
 * поэтому лучше честно не стартовать.
 */
export function telegramConfigured(): boolean {
  return (
    config.telegram.botToken !== "" &&
    config.telegram.chatId !== "" &&
    config.telegram.ownerId !== ""
  );
}

export interface SendOptions {
  readonly keyboard?: InlineKeyboard;
  readonly chatId?: string;
  /** Для outbox-сценариев повтор делает внешний планировщик, а не неразличимый HTTP retry. */
  readonly attempts?: number;
}

/**
 * Отправляет текст, при необходимости разрезав его на несколько сообщений. Куски уходят строго
 * последовательно — параллельная отправка перемешала бы их в чате. Возвращает `message_id`
 * последнего: именно под ним висят кнопки, и именно его потом редактируем.
 *
 * Текст должен быть уже подготовлен `render.ts` — экранирован и размечен нашими тегами.
 */
export async function sendMessage(
  text: string,
  options: SendOptions = {},
): Promise<Result<number>> {
  if (text.trim() === "") {
    return err("нечего отправлять: пустой текст");
  }

  const chunks = splitMessage(text);
  let lastId = 0;
  for (const [index, chunk] of chunks.entries()) {
    const last = index === chunks.length - 1;
    const reply = await call(
      "sendMessage",
      {
        chat_id: options.chatId ?? config.telegram.chatId,
        text: chunk,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(last && options.keyboard !== undefined
          ? { reply_markup: markup(options.keyboard) }
          : {}),
      },
      options.attempts === undefined ? {} : { attempts: options.attempts },
    );
    if (!reply.ok) {
      return reply;
    }
    const sent = v.safeParse(SentSchema, reply.value);
    if (!sent.success) {
      return err("Telegram sendMessage: ответ без message_id");
    }
    lastId = sent.output.message_id;
  }
  return ok(lastId);
}

/**
 * Переписывает уже отправленное сообщение — так карточка «вот что я понял» превращается в
 * результат применения, не засоряя чат. Хвост, не влезший в лимит, уходит отдельными
 * сообщениями: редактированием больше одного сообщения не заменишь.
 */
export async function editMessageText(
  messageId: number,
  text: string,
  options: { readonly keyboard?: InlineKeyboard } = {},
): Promise<Result<void>> {
  // `splitMessage` всегда отдаёт хотя бы один кусок, поэтому проверяем только пустоту текста.
  const [head, ...tail] = splitMessage(text);
  if (head.trim() === "") {
    return err("нечего показывать: пустой текст");
  }

  const reply = await call("editMessageText", {
    chat_id: config.telegram.chatId,
    message_id: messageId,
    text: head,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(options.keyboard === undefined
      ? { reply_markup: { inline_keyboard: [] } }
      : { reply_markup: markup(options.keyboard) }),
  });
  // Правка тем же текстом — не ошибка, а обычное следствие повторного клика.
  if (!reply.ok && !reply.error.includes("message is not modified")) {
    return reply;
  }

  for (const chunk of tail) {
    const sent = await sendMessage(chunk);
    if (!sent.ok) {
      return sent;
    }
  }
  return ok(undefined);
}

/**
 * Гасит спиннер на кнопке. Зовётся первым делом при `callback_query`, иначе у пользователя
 * крутится часик до таймаута, даже если работа уже сделана.
 */
export async function answerCallback(
  callbackQueryId: string,
  text?: string,
): Promise<void> {
  const reply = await call(
    "answerCallbackQuery",
    {
      callback_query_id: callbackQueryId,
      ...(text === undefined ? {} : { text }),
    },
    { attempts: 1 },
  );
  if (!reply.ok) {
    console.error(reply.error);
  }
}

/** Апдейты, которые нас интересуют. Настройка «липкая», поэтому передаём её каждый раз. */
const ALLOWED_UPDATES = ["message", "callback_query"] as const;

/**
 * Long polling. HTTP-таймаут заведомо больше серверного ожидания, иначе клиент рвал бы
 * соединение раньше, чем Телеграм успевает ответить пустым списком.
 */
export async function getUpdates(
  offset: number,
  timeoutSeconds: number,
): Promise<Result<Update[]>> {
  const reply = await call(
    "getUpdates",
    {
      offset,
      timeout: timeoutSeconds,
      allowed_updates: ALLOWED_UPDATES,
    },
    // Один повтор — на случай 429 с `retry_after`; дальше пусть решает цикл бота, иначе
    // остановка ждала бы конца всех попыток.
    { attempts: 2, timeoutMs: (timeoutSeconds + 10) * 1000 },
  );
  if (!reply.ok) {
    // 409 — либо поднят второй инстанс бота, либо висит вебхук. Долбить в тайт-луп бессмысленно
    // и вредно: держим паузу и оставляем в логе внятную причину.
    if (reply.error.includes("HTTP 409")) {
      console.warn(
        "Телеграм отдал 409: похоже, бот запущен ещё где-то или включён вебхук",
      );
      await pause(5000);
    }
    return reply;
  }
  return ok(updates(reply.value));
}

/**
 * Скачивает файл бота (голосовое) в память. `mime` берём из заголовка ответа, но вызывающий
 * знает точнее — в апдейте есть `mime_type` самого голосового.
 */
export async function downloadFile(
  fileId: string,
): Promise<Result<{ bytes: Buffer; mime: string }>> {
  const reply = await call("getFile", { file_id: fileId });
  if (!reply.ok) {
    return reply;
  }
  const file = v.safeParse(FileSchema, reply.value);
  if (!file.success || file.output.file_path === undefined) {
    return err("Telegram getFile: ответ без пути к файлу");
  }
  const { file_path: path, file_size: size } = file.output;
  if (size !== undefined && size > MAX_FILE_BYTES) {
    return err("файл больше 20 МБ — бот такие скачать не может");
  }

  const url = `${config.telegram.apiRoot}/file/bot${config.telegram.botToken}/${path}`;
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  } catch (e: unknown) {
    return err(`скачивание файла: ${errorText(e)}`);
  }
  if (!res.ok) {
    return err(`скачивание файла: HTTP ${String(res.status)}`);
  }

  const bytes = Buffer.from(await res.arrayBuffer());
  const mime = res.headers.get("content-type") ?? "application/octet-stream";
  return ok({ bytes, mime });
}

/**
 * Кто мы и видим ли обычные сообщения в группе. Privacy mode у нашего бота выключен, но
 * состояние проверяем на старте: если его когда-нибудь вернут, бот молча перестанет слышать
 * всё, кроме команд, и причина будет неочевидной.
 */
export async function botInfo(): Promise<
  Result<{ username: string; canReadAllGroupMessages: boolean }>
> {
  const reply = await call("getMe", {});
  if (!reply.ok) {
    return reply;
  }
  const me = v.safeParse(MeSchema, reply.value);
  if (!me.success) {
    return err("Telegram getMe: непонятный ответ");
  }
  return ok({
    username: me.output.username ?? "",
    canReadAllGroupMessages: me.output.can_read_all_group_messages ?? false,
  });
}

// ─── Разбор апдейтов ───────────────────────────────────────────────────────────

const MediaSchema = v.object({
  file_id: v.string(),
  mime_type: v.optional(v.string()),
  duration: v.optional(v.number()),
});

const ChatSchema = v.object({ id: v.number() });

const FromSchema = v.object({ id: v.number() });

const RawMessageSchema = v.object({
  message_id: v.number(),
  chat: ChatSchema,
  from: v.optional(FromSchema),
  text: v.optional(v.string()),
  caption: v.optional(v.string()),
  voice: v.optional(MediaSchema),
  audio: v.optional(MediaSchema),
});

const RawCallbackSchema = v.object({
  id: v.string(),
  from: v.optional(FromSchema),
  data: v.optional(v.string()),
  message: v.optional(v.object({ message_id: v.number(), chat: ChatSchema })),
});

const RawUpdateSchema = v.object({
  update_id: v.number(),
  message: v.optional(RawMessageSchema),
  callback_query: v.optional(RawCallbackSchema),
});

/**
 * Нормализует ответ `getUpdates`. Непонятные апдейты пропускаем молча: Телеграм добавляет типы
 * событий постоянно, и падать из-за незнакомого — верный способ встать намертво.
 */
function updates(raw: unknown): Update[] {
  const list = v.safeParse(v.array(v.unknown()), raw);
  if (!list.success) {
    return [];
  }

  const parsed: Update[] = [];
  for (const item of list.output) {
    const update = v.safeParse(RawUpdateSchema, item);
    if (!update.success) {
      continue;
    }
    const {
      update_id: updateId,
      message,
      callback_query: callback,
    } = update.output;
    const query = callbackOf(callback);
    parsed.push({
      updateId,
      ...(message === undefined ? {} : { message: messageOf(message) }),
      ...(query === undefined ? {} : { callback: query }),
    });
  }
  return parsed;
}

function messageOf(raw: v.InferOutput<typeof RawMessageSchema>): Message {
  const text = raw.text ?? raw.caption;
  const media = raw.voice ?? raw.audio;
  return {
    chatId: raw.chat.id,
    ...(raw.from === undefined ? {} : { fromId: raw.from.id }),
    messageId: raw.message_id,
    ...(text === undefined ? {} : { text }),
    ...(media === undefined
      ? {}
      : {
          voice: {
            fileId: media.file_id,
            mime: media.mime_type ?? "audio/ogg",
            duration: media.duration ?? 0,
          },
        }),
  };
}

/** Нажатие без данных или без сообщения нам бесполезно — отвечать всё равно некуда. */
function callbackOf(
  raw: v.InferOutput<typeof RawCallbackSchema> | undefined,
): CallbackQuery | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const { data, message } = raw;
  if (data === undefined || message === undefined) {
    return undefined;
  }
  return {
    id: raw.id,
    chatId: message.chat.id,
    ...(raw.from === undefined ? {} : { fromId: raw.from.id }),
    messageId: message.message_id,
    data,
  };
}

// ─── Транспорт ─────────────────────────────────────────────────────────────────

const EnvelopeSchema = v.object({
  ok: v.boolean(),
  result: v.optional(v.unknown()),
  description: v.optional(v.string()),
  error_code: v.optional(v.number()),
  parameters: v.optional(v.object({ retry_after: v.optional(v.number()) })),
});

const SentSchema = v.object({ message_id: v.number() });

const FileSchema = v.object({
  file_path: v.optional(v.string()),
  file_size: v.optional(v.number()),
});

const MeSchema = v.object({
  username: v.optional(v.string()),
  can_read_all_group_messages: v.optional(v.boolean()),
});

interface CallOptions {
  readonly timeoutMs?: number;
  readonly attempts?: number;
}

/** Транзиентный отказ переигрываем; ошибку запроса (400, 401, 409) повторять бессмысленно. */
type Attempt =
  | Ok<unknown>
  | (Err & {
      readonly retry: boolean;
      /** Сколько ждать перед повтором, мс. `0` — на усмотрение вызывающего. */
      readonly after: number;
    });

async function call(
  method: string,
  payload: Record<string, unknown>,
  options: CallOptions = {},
): Promise<Result<unknown>> {
  const attempts = options.attempts ?? 3;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const url = `${config.telegram.apiRoot}/bot${config.telegram.botToken}/${method}`;

  let last = err(`Telegram ${method}: запрос не выполнен`);
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const reply = await once(url, method, payload, timeoutMs);
    if (reply.ok) {
      return reply;
    }
    last = err(reply.error);
    if (!reply.retry || attempt === attempts) {
      break;
    }
    await pause(reply.after > 0 ? reply.after : attempt * 1000);
  }
  return last;
}

async function once(
  url: string,
  method: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<Attempt> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e: unknown) {
    return {
      ...err(`Telegram ${method}: ${errorText(e)}`),
      retry: true,
      after: 0,
    };
  }

  const body: unknown = await res.json().catch(function noJson() {
    return null;
  });
  const envelope = v.safeParse(EnvelopeSchema, body);
  if (!envelope.success) {
    return {
      ...err(`Telegram ${method}: непонятный ответ HTTP ${String(res.status)}`),
      retry: res.status >= 500,
      after: 0,
    };
  }

  const { ok: fine, result, description, parameters } = envelope.output;
  if (fine) {
    return ok(result);
  }
  const status = envelope.output.error_code ?? res.status;
  const retryAfter = parameters?.retry_after ?? 0;
  return {
    ...err(
      `Telegram ${method} HTTP ${String(status)}: ${description ?? "без пояснения"}`,
    ),
    retry: status === 429 || status >= 500,
    // Телеграм называет паузу в секундах; больше минуты ждать в цикле бессмысленно.
    after: Math.min(retryAfter, 60) * 1000,
  };
}

function markup(keyboard: InlineKeyboard): {
  inline_keyboard: { text: string; callback_data: string }[][];
} {
  const rows = keyboard.map(function toRow(row) {
    return row.map(function toButton(button) {
      // Длину ключа задаёт вызывающий (`a:<id>` из коротких id `newId()`) — здесь просто
      // фиксируем инвариант: превышение Телеграм отвергает целым сообщением.
      assert(
        Buffer.byteLength(button.data, "utf8") <= CALLBACK_DATA_MAX,
        `callback_data длиннее ${String(CALLBACK_DATA_MAX)} байт: ${button.data}`,
      );
      return { text: button.text, callback_data: button.data };
    });
  });
  return { inline_keyboard: rows };
}

function pause(ms: number): Promise<void> {
  return new Promise(function wait(resolve) {
    setTimeout(resolve, ms);
  });
}

export const onlyForTesting = { updates };
