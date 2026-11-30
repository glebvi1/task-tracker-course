import { config } from "#src/server/config.ts";
import { err, errorText, ok, type Result } from "#src/server/result.ts";

import { askJsonCodex, codexEnabled, probeCodex } from "./codex.ts";

// ПРЯМОЙ транспорт к Claude — по OAuth-токену Claude Code (токен не протухает по расписанию,
// в отличие от ключа API, и именно этого просил пользователь).
//
// Им пользуется РАЗБОР РЕЧИ, и только он. Вход там в пару килобайт, форма ответа задана
// схемой, а человек ждёт ответа прямо сейчас: отдельный процесс на каждую голосовуху стоил бы
// заметного холодного старта, а читать агенту в этом сценарии нечего.
//
// Отчёты ушли на второй транспорт — `agent.ts`, где контекст раскладывается файлами и агент
// сам решает, что открыть. Почему транспорта два, а не один, — `DECISIONS.md` §21.
//
// SDK не тянем: одного POST достаточно, а лишняя зависимость в монорепозитории живёт дольше,
// чем причина, по которой её добавили.

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

/** OAuth-токен ходит по `Authorization: Bearer` и требует эту бету — ключ API не требует. */
const OAUTH_BETA = "oauth-2025-04-20";

/**
 * Обязательная первая часть системного промпта. Проверено живым запросом: с OAuth-токеном
 * Claude Code без неё API отвечает `429 rate_limit_error` — маскирующая ошибка, по которой
 * причину не восстановить. С ней тот же запрос проходит. Наши правила идут следующим блоком
 * и на это ограничение не влияют.
 */
const CLAUDE_CODE_IDENTITY =
  "You are Claude Code, Anthropic's official CLI for Claude.";

/**
 * Потолок ответа. Параметр в Messages API обязательный — совсем не передать его нельзя,
 * поэтому здесь один щедрый предохранитель вместо потолков на каждый сценарий: длину диктует
 * задача в промпте, а не лимит. Обрезка ответа — это молча потерянный кусок разбора или,
 * хуже, потерянное намерение из голосовухи.
 */
const MAX_TOKENS = 32_000;

/** Сколько усилия тратит модель: управляет и глубиной размышления, и общим расходом токенов. */
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface Ask {
  /** Плашка роли и правила. Уходит вторым системным блоком, после идентификации. */
  readonly system: string;
  readonly user: string;
  readonly maxTokens?: number;
  /** Просим строгий JSON. Заодно снижает усилие: разбор речи — не работа на глубину. */
  readonly json?: boolean;
  readonly effort?: Effort;
  /** JSON Schema для `codex exec --output-schema`; Claude продолжает валидироваться промптом. */
  readonly outputSchema?: Readonly<Record<string, unknown>>;
}

export type LlmStatus =
  | "ok"
  | "unconfigured"
  | "unauthorized"
  | "limited"
  | "unavailable";

export interface LlmHealth {
  readonly ok: boolean;
  readonly provider: "claude" | "codex";
  readonly status: LlmStatus;
  readonly checkedAt: string;
  readonly cached: boolean;
}

type Probe = () => Promise<Result<void>>;

interface CachedHealth extends Omit<LlmHealth, "cached"> {
  readonly expiresAt: number;
}

// `/api/health` публичен, поэтому live-проба не должна превращаться в дешёвый способ
// расходовать подписочный лимит частыми запросами. Реальный capture всё равно обновляет
// кэш немедленно, а фоновому мониторингу достаточно часового/пятиминутного окна.
const HEALTHY_TTL_MS = 60 * 60 * 1000;
const UNHEALTHY_TTL_MS = 5 * 60 * 1000;

class LlmHealthCache {
  private cached: CachedHealth | null = null;
  private pending: Promise<LlmHealth> | null = null;

  status(probe: Probe, at = Date.now()): Promise<LlmHealth> {
    if (this.cached !== null && this.cached.expiresAt > at) {
      return Promise.resolve(publicHealth(this.cached, true));
    }
    if (this.pending !== null) {
      return this.pending;
    }
    this.pending = probe()
      .then((reply) => this.remember(reply, at, false))
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  remember(reply: Result<unknown>, at = Date.now(), cached = true): LlmHealth {
    const health = healthFrom(reply, at);
    const ttl = health.ok ? HEALTHY_TTL_MS : UNHEALTHY_TTL_MS;
    this.cached = { ...health, expiresAt: at + ttl };
    return publicHealth(this.cached, cached);
  }

  reset(): void {
    this.cached = null;
    this.pending = null;
  }
}

const healthCache = new LlmHealthCache();

/** Настроен ли выбранный LLM. Без него CRUD и план/факт всё равно работают. */
export function llmEnabled(): boolean {
  return config.llm.provider === "codex"
    ? codexEnabled()
    : config.llm.claude.oauthToken !== "";
}

/** Реальная доступность выбранной модели; результат кэшируется, а параллельные пробы сливаются. */
export function llmHealth(): Promise<LlmHealth> {
  return healthCache.status(probeLlm);
}

/**
 * Спрашивает модель и возвращает текст ответа. Не бросает: сеть и лимиты — ожидаемые исходы.
 * Транзиентные отказы (429, 5xx) переигрываются с нарастающей паузой: провайдер регулярно
 * отвечает «перегружен», и один такой ответ не должен стоить пользователю разбора речи.
 *
 * Наружу не выставлена: единственный сценарий этого транспорта — структурированный ответ,
 * и вызывающие ходят через `askJson`.
 */
async function ask(request: Ask): Promise<Result<string>> {
  if (!llmEnabled()) {
    return err("Claude не сконфигурирован — нет ANTHROPIC_OAUTH_TOKEN");
  }

  const attempts = 3;
  let last = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const reply = await askClaude(request);
    if (reply.ok) {
      return reply;
    }
    last = reply.error;
    if (!transient(reply.error) || attempt === attempts) {
      break;
    }
    await pause(attempt * 2000);
  }
  return err(last);
}

/**
 * Спрашивает модель и разбирает ответ как JSON. Модели любят обрамлять JSON markdown-оградой
 * и подписью — снимаем её здесь, чтобы этим не занимался каждый вызывающий.
 */
export async function askJson(request: Ask): Promise<Result<unknown>> {
  if (config.llm.provider === "codex") {
    const reply = await askJsonCodex(request);
    healthCache.remember(reply);
    return reply;
  }
  const reply = await ask({ ...request, json: true });
  healthCache.remember(reply);
  if (!reply.ok) {
    return reply;
  }
  const raw = stripFence(reply.value);
  try {
    return ok(JSON.parse(raw));
  } catch {
    return err(`модель вернула не JSON: ${raw.slice(0, 200)}`);
  }
}

async function askClaude(
  request: Ask,
  signal?: AbortSignal,
): Promise<Result<string>> {
  const { oauthToken, model } = config.llm.claude;

  // Системный промпт — массив блоков: идентификация Claude Code первой (без неё токен не
  // принимается), наши правила второй. Склейка в одну строку тоже работает, но раздельными
  // блоками идентификацию труднее случайно потерять при правке промпта.
  const system = [
    { type: "text", text: CLAUDE_CODE_IDENTITY },
    {
      type: "text",
      text: request.json ? jsonRules(request.system) : request.system,
    },
  ];

  // Размышление на структурированном ответе только мешает: форма задана схемой, а лишние
  // токены съедают лимит и роняют разбор. Для прозы наоборот — оставляем включённым.
  // `temperature` не передаём никогда: на Opus 5 параметр удалён, запрос падает с 400.
  const thinking = request.json ? { type: "disabled" } : { type: "adaptive" };
  const effort: Effort = request.effort ?? (request.json ? "low" : "high");

  const body = {
    model,
    max_tokens: request.maxTokens ?? MAX_TOKENS,
    system,
    thinking,
    output_config: { effort },
    messages: [{ role: "user", content: request.user }],
  };

  let res: Response;
  try {
    res = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "anthropic-version": ANTHROPIC_VERSION,
        authorization: `Bearer ${oauthToken}`,
        "anthropic-beta": OAUTH_BETA,
      },
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (e: unknown) {
    return err(errorText(e));
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    return err(`Anthropic HTTP ${String(res.status)} ${detail.slice(0, 300)}`);
  }

  const payload = (await res.json().catch(() => null)) as ClaudeReply | null;

  // Классификаторы могут отклонить запрос — это HTTP 200 со `stop_reason: "refusal"`, а не
  // ошибка транспорта. Читать `content` до проверки нельзя: там пусто.
  if (payload?.stop_reason === "refusal") {
    const category = payload.stop_details?.category ?? "без категории";
    return err(`Claude отклонил запрос (${category})`);
  }

  const text = (payload?.content ?? [])
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("")
    .trim();

  if (text === "") {
    const reason = payload?.stop_reason ?? "нет";
    return err(`Claude вернул пустой ответ (stop_reason: ${reason})`);
  }
  if (payload?.stop_reason === "max_tokens") {
    return err("Claude обрезал ответ по лимиту токенов");
  }
  return ok(text);
}

async function probeLlm(): Promise<Result<void>> {
  if (!llmEnabled()) {
    return err(
      config.llm.provider === "codex"
        ? "Codex не сконфигурирован"
        : "Claude не сконфигурирован",
    );
  }
  if (config.llm.provider === "codex") {
    return probeCodex();
  }
  const reply = await askClaude(
    {
      system: "Проверка доступности модели.",
      user: "Ответь одним словом: ok",
      maxTokens: 8,
      effort: "low",
    },
    AbortSignal.timeout(15_000),
  );
  return reply.ok ? ok(undefined) : reply;
}

function healthFrom(
  reply: Result<unknown>,
  at: number,
): Omit<CachedHealth, "expiresAt"> {
  const status = reply.ok ? "ok" : failureStatus(reply.error);
  return {
    ok: reply.ok,
    provider: config.llm.provider,
    status,
    checkedAt: new Date(at).toISOString(),
  };
}

function failureStatus(error: string): Exclude<LlmStatus, "ok"> {
  if (/не сконфигурирован|auth\.json|oauth_token/i.test(error)) {
    return "unconfigured";
  }
  if (
    /401|unauthorized|token_invalidated|authentication|not logged in/i.test(
      error,
    )
  ) {
    return "unauthorized";
  }
  if (/429|rate.?limit|usage limit|quota/i.test(error)) {
    return "limited";
  }
  return "unavailable";
}

function publicHealth(health: CachedHealth, cached: boolean): LlmHealth {
  return {
    ok: health.ok,
    provider: health.provider,
    status: health.status,
    checkedAt: health.checkedAt,
    cached,
  };
}

/**
 * Хвост системного промпта для структурированного ответа. Запрет на служебные XML-теги — из
 * рекомендаций Anthropic: при выключенном размышлении модель изредка роняет внутреннюю
 * разметку в видимый ответ, и общая формулировка работает надёжнее перечисления тегов.
 */
function jsonRules(system: string): string {
  return `${system}

Отвечай ТОЛЬКО валидным JSON: без markdown-ограды, без пояснений до или после.
Не включай в ответ служебные или внутренние XML-теги.`;
}

/** Снимает ```json-ограду и текст вокруг объекта, оставляя сам объект или массив. */
export function stripFence(raw: string): string {
  const text = raw
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/, "")
    .trim();
  const firstObject = text.indexOf("{");
  const firstArray = text.indexOf("[");
  const start =
    firstArray !== -1 && (firstObject === -1 || firstArray < firstObject)
      ? firstArray
      : firstObject;
  if (start === -1) {
    return text;
  }
  const close = text.lastIndexOf(start === firstArray ? "]" : "}");
  return close === -1 ? text.slice(start) : text.slice(start, close + 1);
}

/** Перегрузка и лимиты проходят сами — повторяем. Остальное (400, 401) повторять бессмысленно. */
export function transient(error: string): boolean {
  return /HTTP (429|5\d\d)|overloaded|ECONNRESET|ETIMEDOUT|fetch failed/i.test(
    error,
  );
}

function pause(ms: number): Promise<void> {
  return new Promise(function wait(resolve) {
    setTimeout(resolve, ms);
  });
}

interface ClaudeReply {
  content?: { type?: string; text?: string }[];
  stop_reason?: string;
  stop_details?: { category?: string } | null;
}

export const onlyForTesting = { LlmHealthCache, failureStatus };
