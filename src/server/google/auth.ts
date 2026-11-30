import { createPrivateKey, createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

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

// Вход в Google под «роботом» — сервисным аккаунтом. Доступ к таблицам выдан
// обычным шарингом на его почту, поэтому ни OAuth-танца с пользователем, ни Domain-Wide
// Delegation не нужно: подписываем JWT приватным ключом робота и меняем его на токен.
//
// SDK намеренно нет. `googleapis` тянет за собой полсотни пакетов ради трёх GET-запросов,
// а весь протокол здесь — одна подпись RS256 и один обмен по HTTP.

const TOKEN_URL = "https://oauth2.googleapis.com/token";

const SCOPES = "https://www.googleapis.com/auth/spreadsheets.readonly";

/** Больше часа Google всё равно не выдаёт. */
const ASSERTION_TTL_SECONDS = 3600;

/** Обновляем заранее: токен, живущий последние минуты, может протухнуть в полёте запроса. */
const REFRESH_BEFORE_MS = 5 * 60 * 1000;

const REQUEST_TIMEOUT_MS = 20_000;
const ATTEMPTS = 3;

/**
 * Задан ли путь к ключу. Пустое значение — явный выключатель: синхронизация не запускается,
 * остальной сервис работает как обычно. Живой доступ проверяется только запросом токена —
 * существование файла синхронно не читаем.
 */
export function googleConfigured(): boolean {
  return config.google.serviceAccountFile !== "";
}

interface CachedToken {
  readonly token: string;
  /** Момент истечения в миллисекундах эпохи. */
  readonly expiresAt: number;
}

let cached: CachedToken | null = null;
let pending: Promise<Result<string>> | null = null;

/**
 * Токен доступа. Кешируется: за один прогон синхронизации в Google уходит десяток запросов,
 * и добывать под каждый свой токен — лишний обмен и лишний повод упереться в лимиты.
 */
export async function accessToken(): Promise<Result<string>> {
  const fresh = cached;
  if (fresh !== null && Date.now() < fresh.expiresAt - REFRESH_BEFORE_MS) {
    return ok(fresh.token);
  }
  // Синхронизация дёргает источники параллельно, и на холодном кеше все они пришли бы за
  // токеном одновременно. Общее незавершённое обещание сводит это к одному обмену.
  pending ??= requestToken().finally(function release() {
    pending = null;
  });
  return pending;
}

/**
 * Авторизованный GET, отдающий разобранный JSON. Форму ответа проверяет вызывающий: здесь
 * известно только то, что ответ — валидный JSON.
 */
export async function googleJson(
  url: string,
  what: string,
): Promise<Result<unknown>> {
  let last = err(`${what}: запрос не выполнен`);
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const token = await accessToken();
    // Ключа нет или он битый — это не транзиентный отказ, повторять нечего.
    if (!token.ok) {
      return token;
    }

    const reply = await once(url, what, token.value);
    if (reply.ok) {
      return reply;
    }
    last = err(reply.error);
    if (!reply.retry || attempt === ATTEMPTS) {
      break;
    }
    await pause(reply.after > 0 ? reply.after : attempt * 1000);
  }
  return last;
}

// ─── Обмен подписанного JWT на токен ───────────────────────────────────────────

const TokenSchema = v.object({
  access_token: v.pipe(v.string(), v.minLength(1)),
  expires_in: v.number(),
});

async function requestToken(): Promise<Result<string>> {
  const key = await serviceAccountKey();
  if (!key.ok) {
    return key;
  }
  const assertion = signedAssertion(key.value);
  if (!assertion.ok) {
    return assertion;
  }

  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: assertion.value,
  });

  let res: Response;
  try {
    res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e: unknown) {
    return err(`Google OAuth: ${errorText(e)}`);
  }

  const text = await res.text().catch(function noBody() {
    return "";
  });
  if (!res.ok) {
    return err(`Google OAuth: HTTP ${String(res.status)} ${short(text)}`);
  }

  const parsed = v.safeParse(TokenSchema, jsonOf(text));
  if (!parsed.success) {
    return err("Google OAuth: ответ без access_token");
  }
  const { access_token: token, expires_in: ttl } = parsed.output;
  cached = { token, expiresAt: Date.now() + ttl * 1000 };
  return ok(token);
}

/**
 * Ключ робота как его отдаёт Google Cloud. Проверяем ровно те три поля, которыми пользуемся:
 * файл могли подменить, обрезать при копировании или прислать не тот.
 */
const KeySchema = v.object({
  client_email: v.pipe(v.string(), v.minLength(1)),
  private_key: v.pipe(v.string(), v.includes("PRIVATE KEY")),
  private_key_id: v.pipe(v.string(), v.minLength(1)),
});

type ServiceAccountKey = v.InferOutput<typeof KeySchema>;

/**
 * Почта робота. Нужна ровно для одного: сказать человеку, кому расшарить таблицу. Скоуп
 * `spreadsheets.readonly` ограничивает, ЧТО робот умеет, а не к чему у него есть доступ, —
 * произвольную таблицу по ссылке он не прочитает, пока её не откроют на эту почту.
 */
export async function robotEmail(): Promise<Result<string>> {
  const key = await serviceAccountKey();
  return key.ok ? ok(key.value.client_email) : key;
}

async function serviceAccountKey(): Promise<Result<ServiceAccountKey>> {
  const path = keyPath();
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e: unknown) {
    return err(
      `ключ сервисного аккаунта не прочитан (${path}): ${errorText(e)}`,
    );
  }

  const parsed = v.safeParse(KeySchema, jsonOf(text));
  if (!parsed.success) {
    return err(
      `ключ сервисного аккаунта повреждён (${path}): нужны client_email, private_key, private_key_id`,
    );
  }
  return ok(parsed.output);
}

/**
 * Путь из настроек считается от корня пакета, а не от текущей директории процесса: сервер
 * поднимают и из `service/tracker`, и из корня монорепозитория, и из systemd.
 */
function keyPath(): string {
  const packageRoot = resolve(import.meta.dirname, "../../..");
  return resolve(packageRoot, config.google.serviceAccountFile);
}

function signedAssertion(key: ServiceAccountKey): Result<string> {
  const issued = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: key.private_key_id };
  const claims = {
    iss: key.client_email,
    scope: SCOPES,
    aud: TOKEN_URL,
    iat: issued,
    exp: issued + ASSERTION_TTL_SECONDS,
  };
  const payload = `${base64url(header)}.${base64url(claims)}`;

  try {
    const signer = createSign("RSA-SHA256");
    signer.update(payload);
    const signature = signer
      .sign(createPrivateKey(key.private_key))
      .toString("base64url");
    return ok(`${payload}.${signature}`);
  } catch (e: unknown) {
    return err(`подпись JWT не удалась: ${errorText(e)}`);
  }
}

function base64url(x: unknown): string {
  return Buffer.from(JSON.stringify(x), "utf8").toString("base64url");
}

// ─── Транспорт ─────────────────────────────────────────────────────────────────

/** Транзиентный отказ переигрываем; 400 и 403 повторять бессмысленно — доступа просто нет. */
type Attempt =
  | Ok<unknown>
  | (Err & {
      readonly retry: boolean;
      /** Пауза перед повтором, мс. `0` — на усмотрение вызывающего. */
      readonly after: number;
    });

async function once(
  url: string,
  what: string,
  token: string,
): Promise<Attempt> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e: unknown) {
    return { ...err(`${what}: ${errorText(e)}`), retry: true, after: 0 };
  }

  const text = await res.text().catch(function noBody() {
    return "";
  });

  if (!res.ok) {
    // 401 при живом ключе — почти всегда протухший токен: сбрасываем кеш и пробуем ещё раз.
    if (res.status === 401) {
      cached = null;
    }
    return {
      ...err(`${what}: HTTP ${String(res.status)} ${short(text)}`),
      retry: res.status === 401 || res.status === 429 || res.status >= 500,
      after: retryAfterMs(res),
    };
  }

  const body = jsonOf(text);
  if (body === undefined) {
    return { ...err(`${what}: ответ не JSON`), retry: true, after: 0 };
  }
  return ok(body);
}

/** `undefined` — текст не разобрался как JSON (сам JSON `undefined` не выражает). */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function retryAfterMs(res: Response): number {
  const header = res.headers.get("retry-after");
  const seconds = Number(header);
  if (header === null || !Number.isFinite(seconds) || seconds <= 0) {
    return 0;
  }
  // Ждать в цикле дольше минуты бессмысленно — прогон всё равно повторится по расписанию.
  return Math.min(seconds, 60) * 1000;
}

/** Тело ошибки Google — это HTML или простыня JSON; в лог нужен только опознавательный кусок. */
function short(text: string): string {
  return text.replaceAll(/\s+/gu, " ").trim().slice(0, 200);
}

function pause(ms: number): Promise<void> {
  return new Promise(function wait(resolve_) {
    setTimeout(resolve_, ms);
  });
}
