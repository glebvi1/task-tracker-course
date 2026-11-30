/* eslint-disable n/no-process-env --
   дочернему CLI собираем своё минимальное окружение; секреты сервера в него
   не попадают */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { config } from "#src/server/config.ts";
import { newId } from "#src/server/db.ts";
import { err, errorText, ok, type Result } from "#src/server/result.ts";

import type { AgentTask } from "./agent.ts";
import type { Ask, Effort } from "./provider.ts";

type Priority = "high" | "low";

interface RunTask {
  readonly dir: string;
  readonly prompt: string;
  readonly effort: Effort;
  readonly priority: Priority;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly readerRoot?: string;
  readonly timeoutMs?: number;
}

interface Queued {
  readonly work: () => Promise<Result<string>>;
  readonly resolve: (x: Result<string>) => void;
  readonly reject: (e: unknown) => void;
}

/**
 * `auth.json` обновляется самим CLI. Два процесса с одной копией могли бы
 * одновременно повернуть refresh-токен и перетереть файл, поэтому все прогоны
 * идут строго по одному. Разбор речи стоит над ещё не начатым отчётом: там ждёт
 * человек, а отчёт может подождать в очереди.
 */
class PriorityQueue {
  private readonly high: Queued[] = [];
  private readonly low: Queued[] = [];
  private active = false;

  run(
    priority: Priority,
    work: () => Promise<Result<string>>,
  ): Promise<Result<string>> {
    return new Promise<Result<string>>((resolve, reject) => {
      const queue = priority === "high" ? this.high : this.low;
      queue.push({ work, resolve, reject });
      this.next();
    });
  }

  private next(): void {
    if (this.active) {
      return;
    }
    const queued = this.high.shift() ?? this.low.shift();
    if (queued === undefined) {
      return;
    }
    this.active = true;
    void queued
      .work()
      .then(queued.resolve, queued.reject)
      .finally(() => {
        this.active = false;
        this.next();
      });
  }
}

const queue = new PriorityQueue();

/** Авторизация Codex лежит файлом в постоянном `$CODEX_HOME`. */
export function codexEnabled(): boolean {
  // eslint-disable-next-line n/no-sync -- публичные `llmEnabled`/`agentEnabled` синхронны, файл мал и локален
  return existsSync(path.join(config.llm.codex.home, "auth.json"));
}

/** Короткий прогон со структурированным ответом — высокий приоритет, без shell. */
export async function askJsonCodex(request: Ask): Promise<Result<unknown>> {
  return askJsonCodexWith(request, 3, config.llm.agentTimeoutMs);
}

/**
 * Реальная проверка авторизации, а не наличие `auth.json`. Одна короткая попытка: health probe
 * не должна занимать очередь на пять минут или расходовать лимит повторными запросами.
 */
export async function probeCodex(): Promise<Result<void>> {
  const reply = await askJsonCodexWith(
    {
      system: "Проверка доступности модели.",
      user: 'Верни {"ok":true}.',
      effort: "low",
      outputSchema: HEALTH_SCHEMA,
    },
    1,
    15_000,
  );
  return reply.ok ? ok(undefined) : reply;
}

async function askJsonCodexWith(
  request: Ask,
  count: number,
  timeoutMs: number,
): Promise<Result<unknown>> {
  if (!codexEnabled()) {
    return err(
      `Codex не сконфигурирован — нет ${path.join(config.llm.codex.home, "auth.json")}`,
    );
  }

  const dir = path.join(config.llm.agentWorkspace, `ask-${newId()}`);
  await mkdir(dir, { recursive: true });
  try {
    const reply = await attempts(
      {
        dir,
        prompt: `${request.system}\n\n${request.user}`,
        effort: codexEffort(request.effort ?? "low"),
        priority: "high",
        outputSchema: request.outputSchema ?? JSON_OBJECT_SCHEMA,
        timeoutMs,
      },
      count,
      2000,
    );
    if (!reply.ok) {
      return reply;
    }
    return json(reply.value);
  } catch (e: unknown) {
    return err(errorText(e));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(function ignore() {
      // Не удалить временный JSON — не повод терять уже готовый черновик.
    });
  }
}

/** Длинный прогон отчёта — низкий приоритет и право читать материалы workspace. */
export function runCodexAgent(
  dir: string,
  task: AgentTask,
): Promise<Result<string>> {
  const prompt = [
    task.system,
    "Shell недоступен. Прочитай task.md через MCP-инструмент report_reader.read и выполни задание.",
    "Остальные доступные материалы перечисляет report_reader.list; читай только относящиеся к заданию.",
    task.outputSchema === undefined
      ? "Ответ — только сам текст разбора: без преамбулы, без заголовков и без пояснений о проделанной работе."
      : "Ответ должен точно соответствовать переданной JSON Schema; не описывай схему и не добавляй текст вокруг JSON.",
  ].join("\n\n");
  return attempts(
    {
      dir,
      prompt,
      effort: codexEffort(task.effort ?? "high"),
      priority: "low",
      ...(task.outputSchema === undefined
        ? {}
        : { outputSchema: task.outputSchema }),
      readerRoot: dir,
    },
    2,
    5000,
  );
}

async function attempts(
  task: RunTask,
  count: number,
  backoffMs: number,
): Promise<Result<string>> {
  let last = "";
  for (let attempt = 1; attempt <= count; attempt++) {
    const reply = await queue.run(task.priority, () => once(task));
    if (reply.ok) {
      return reply;
    }
    last = reply.error;
    if (!retryable(reply.error) || attempt === count) {
      break;
    }
    await pause(attempt * backoffMs);
  }
  return err(last);
}

async function once(task: RunTask): Promise<Result<string>> {
  const output = path.join(task.dir, ".codex-output.txt");
  const schema = path.join(task.dir, ".codex-output-schema.json");
  await rm(output, { force: true }).catch(function ignore() {
    // Отсутствующий файл перед первой попыткой — норма.
  });
  if (task.outputSchema !== undefined) {
    await writeFile(schema, JSON.stringify(task.outputSchema), "utf8");
  }

  const args = codexArgs(task, output, schema);
  const ran = await run(config.llm.codex.bin, args, {
    cwd: task.dir,
    timeoutMs: task.timeoutMs ?? config.llm.agentTimeoutMs,
    env: childEnv(),
    stdin: task.prompt,
  });
  if (!ran.ok) {
    return ran;
  }

  try {
    const text = (await readFile(output, "utf8")).trim();
    return text === "" ? err("Codex вернул пустой ответ") : ok(text);
  } catch (e: unknown) {
    return err(`Codex не записал финальный ответ: ${errorText(e)}`);
  }
}

function codexArgs(task: RunTask, output: string, schema: string): string[] {
  const args = [
    "exec",
    "--output-last-message",
    output,
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    "--color",
    "never",
    "-c",
    'approval_policy="never"',
    "--model",
    config.llm.codex.model,
    "--config",
    "project_doc_max_bytes=0",
    "--config",
    'web_search="disabled"',
    "--config",
    `model_reasoning_effort="${task.effort}"`,
    "--config",
    "features.shell_tool=false",
    "--config",
    "agents.enabled=false",
  ];
  if (task.outputSchema !== undefined) {
    args.push("--output-schema", schema);
  }
  if (task.readerRoot !== undefined) {
    args.push(...reportReaderConfig(task.readerRoot));
  }
  // Промпт идёт по stdin: так и длинный текст, и любые кавычки не становятся аргументом shell.
  args.push("-");
  return args;
}

/** MCP получает ровно каталог этого прогона; capture запускается без MCP вовсе. */
function reportReaderConfig(root: string): string[] {
  const script = path.join(import.meta.dirname, "report-reader.ts");
  return [
    "--config",
    `mcp_servers.report_reader.command=${tomlString(process.execPath)}`,
    "--config",
    `mcp_servers.report_reader.args=${tomlArray([script, root])}`,
    "--config",
    "mcp_servers.report_reader.required=true",
    "--config",
    'mcp_servers.report_reader.enabled_tools=["list","read"]',
    "--config",
    'mcp_servers.report_reader.default_tools_approval_mode="approve"',
    "--config",
    "mcp_servers.report_reader.startup_timeout_sec=10",
    "--config",
    "mcp_servers.report_reader.tool_timeout_sec=10",
  ];
}

function tomlArray(items: readonly string[]): string {
  return `[${items.map(tomlString).join(",")}]`;
}

/** JSON-строка — допустимая basic string TOML и корректно закрывает Windows-пути. */
function tomlString(x: string): string {
  return JSON.stringify(x);
}

function childEnv(): NodeJS.ProcessEnv {
  const passed: NodeJS.ProcessEnv = {
    CODEX_HOME: config.llm.codex.home,
    HOME: process.env.HOME ?? process.env.USERPROFILE ?? "/root",
  };
  for (const name of [
    "PATH",
    "Path",
    "SystemRoot",
    "TEMP",
    "TMP",
    "APPDATA",
    "LOCALAPPDATA",
    "ComSpec",
  ]) {
    const value = process.env[name];
    if (value !== undefined) {
      passed[name] = value;
    }
  }
  return passed;
}

async function run(
  bin: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly env: NodeJS.ProcessEnv;
    readonly stdin: string;
  },
): Promise<Result<string>> {
  const command = await executable(bin, args);
  return new Promise(function started(resolve) {
    let child;
    try {
      child = spawn(command.bin, command.args, {
        cwd: options.cwd,
        // На Unix отдельная process group позволяет таймауту прибить и npm-wrapper, и
        // нативный Codex, и MCP-reader одним сигналом.
        detached: process.platform !== "win32",
        env: options.env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: command.shell,
      });
    } catch (e: unknown) {
      resolve(err(`не удалось запустить «${bin}»: ${errorText(e)}`));
      return;
    }
    let out = "";
    let errText = "";
    let authTail = "";
    let authFailed = false;
    let settled = false;
    let overdue = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", function chunk(part: string) {
      out = capped(out, part);
    });
    child.stderr.on("data", function chunk(part: string) {
      errText = capped(errText, part);
      scanAuthentication(part);
    });

    const killer = setTimeout(function expired() {
      overdue = true;
      void terminate(child).then(function terminated() {
        finish(err(`Codex не уложился в ${String(options.timeoutMs)} мс`));
      });
    }, options.timeoutMs);

    child.on("error", function failed(e: Error) {
      if (!overdue) {
        finish(err(`не удалось запустить «${bin}»: ${e.message}`));
      }
    });
    child.stdin.on("error", function failed(e: Error) {
      if (!overdue) {
        finish(err(`не удалось передать промпт в «${bin}»: ${e.message}`));
      }
    });
    child.on("close", function closed(code: number | null) {
      if (overdue) {
        return;
      }
      if (code === 0) {
        finish(ok(out));
        return;
      }
      if (authFailed) {
        finish(err("Codex отклонил авторизацию (401 token_invalidated)"));
        return;
      }
      const detail = (errText || out).slice(0, OUTPUT_LIMIT).trim();
      finish(err(`Codex вышел с кодом ${String(code)}: ${detail}`));
    });

    function scanAuthentication(part: string): void {
      const scanned = authTail + part;
      if (authenticationFailure(scanned)) {
        authFailed = true;
      }
      // Маркер может попасть на границу чанков, поэтому держим небольшой хвост.
      authTail = scanned.slice(-200);
    }

    function finish(result: Result<string>): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(killer);
      resolve(result);
    }

    try {
      child.stdin.end(options.stdin, "utf8");
    } catch (e: unknown) {
      finish(err(`не удалось передать промпт в «${bin}»: ${errorText(e)}`));
    }
  });
}

interface Executable {
  readonly bin: string;
  readonly args: string[];
  readonly shell: boolean;
}

/**
 * npm ставит Codex на Windows как `codex.cmd`. Node запускает такой shim только через shell,
 * а shell склеивает аргументы и съедает кавычки TOML-конфига MCP. Обходим shim и вызываем его
 * JS-entry тем же Node-процессом: массив аргументов тогда доезжает байт-в-байт.
 */
async function executable(
  bin: string,
  args: readonly string[],
  platform = process.platform,
): Promise<Executable> {
  if (platform !== "win32" || !bin.toLowerCase().endsWith(".cmd")) {
    return { bin, args: [...args], shell: false };
  }
  const entry = await windowsCodexEntry(bin);
  if (entry !== null) {
    return { bin: process.execPath, args: [entry, ...args], shell: false };
  }
  // Сохраняем понятную ошибку запуска для явно заданного, но отсутствующего `.cmd`.
  return { bin, args: [...args], shell: true };
}

async function windowsCodexEntry(bin: string): Promise<string | null> {
  const shim = await windowsShim(bin);
  if (shim === null) {
    return null;
  }
  const entry = path.join(
    path.dirname(shim),
    "node_modules",
    "@openai",
    "codex",
    "bin",
    "codex.js",
  );
  return (await exists(entry)) ? entry : null;
}

async function windowsShim(bin: string): Promise<string | null> {
  if (path.isAbsolute(bin) || path.dirname(bin) !== ".") {
    const resolved = path.resolve(bin);
    return (await exists(resolved)) ? resolved : null;
  }
  const pathValue = process.env.PATH ?? process.env.Path ?? "";
  for (const rawDir of pathValue.split(path.delimiter)) {
    const dir = rawDir.replaceAll(/^"|"$/gu, "").trim();
    if (dir === "") {
      continue;
    }
    const candidate = path.join(dir, bin);
    if (await exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** Таймаут освобождает очередь только после завершения всего дерева Codex. */
function terminate(child: ChildProcess): Promise<void> {
  return new Promise(function killing(resolve) {
    const pid = child.pid;
    if (pid === undefined) {
      child.kill("SIGKILL");
      resolve();
      return;
    }
    const fallback =
      process.platform === "win32"
        ? setTimeout(function stuck() {
            child.kill("SIGKILL");
          }, 2000)
        : undefined;
    child.once("close", finish);
    if (process.platform !== "win32") {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      return;
    }

    // На Windows JS-entry запускает нативный Codex дочерним процессом. `taskkill /t`
    // завершает всё дерево; событие `close` выше не даёт очереди освободиться раньше.
    const taskkill = spawn("taskkill.exe", ["/pid", String(pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    });
    taskkill.on("error", function failed() {
      child.kill("SIGKILL");
    });

    function finish(): void {
      if (fallback !== undefined) {
        clearTimeout(fallback);
      }
      resolve();
    }
  });
}

const OUTPUT_LIMIT = 16_000;

function capped(kept: string, part: string): string {
  return (kept + part).slice(-OUTPUT_LIMIT);
}

function authenticationFailure(text: string): boolean {
  return /401|unauthorized|token_invalidated|authentication token|not logged in/i.test(
    text,
  );
}

function json(raw: string): Result<unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return ok(withoutNullProperties(parsed));
  } catch {
    return err(`Codex вернул не JSON: ${raw.slice(0, 200)}`);
  }
}

function withoutNullProperties(x: unknown): unknown {
  if (Array.isArray(x)) {
    return x.map(withoutNullProperties);
  }
  if (x === null || typeof x !== "object") {
    return x;
  }
  const cleaned: Record<string, unknown> = {};
  for (const [name, child] of Object.entries(x)) {
    if (child !== null) {
      cleaned[name] = withoutNullProperties(child);
    }
  }
  return cleaned;
}

function retryable(error: string): boolean {
  if (
    /не уложился|не удалось запустить|401|unauthorized|authentication|not logged in/i.test(
      error,
    )
  ) {
    return false;
  }
  return (
    /429|5\d\d|rate.?limit|overloaded|ECONNRESET|ETIMEDOUT|fetch failed/i.test(
      error,
    ) || /connection reset|stream disconnected|пустой ответ/i.test(error)
  );
}

/** Claude знает `max`, а Codex CLI — только до `xhigh`; в нынешних сценариях используются `low` и `high`. */
function codexEffort(effort: Effort): Exclude<Effort, "max"> {
  return effort === "max" ? "xhigh" : effort;
}

function pause(ms: number): Promise<void> {
  return new Promise(function wait(resolve) {
    setTimeout(resolve, ms);
  });
}

// Structured Outputs требует перечислить и сделать обязательными все поля каждого объекта.
// Необязательные доменные поля поэтому nullable, а `json()` убирает `null` перед Valibot.
const STRING = { type: "string" };
const BOOLEAN_OR_NULL = { type: ["boolean", "null"] };
const STRING_OR_NULL = { type: ["string", "null"] };

const JSON_OBJECT_SCHEMA = strictObject({
  intents: {
    type: "array",
    items: {
      anyOf: [
        intent("create-task", {
          title: STRING,
          projectId: STRING_OR_NULL,
          projectName: STRING_OR_NULL,
          intoCurrentSprint: BOOLEAN_OR_NULL,
          done: BOOLEAN_OR_NULL,
          log: STRING_OR_NULL,
          plannedFor: STRING_OR_NULL,
          remindOn: STRING_OR_NULL,
          remindTime: STRING_OR_NULL,
          eventOn: STRING_OR_NULL,
          eventTime: STRING_OR_NULL,
        }),
        intent("complete-task", {
          taskId: STRING,
          log: STRING_OR_NULL,
        }),
        intent("kill-task", { taskId: STRING }),
        intent("log-task", {
          taskId: STRING,
          text: STRING,
          start: BOOLEAN_OR_NULL,
        }),
        intent("plan-task", { taskId: STRING, day: STRING }),
        intent("remind-task", {
          taskId: STRING,
          remindOn: STRING,
          remindTime: STRING_OR_NULL,
        }),
        intent("event-task", {
          taskId: STRING,
          eventOn: STRING,
          eventTime: STRING_OR_NULL,
        }),
        intent("create-sprint", {
          projectId: STRING_OR_NULL,
          projectName: STRING_OR_NULL,
          title: STRING_OR_NULL,
          startsOn: STRING,
          endsOn: STRING,
        }),
        intent("sprint-task", {
          taskId: STRING,
          sprintId: STRING_OR_NULL,
        }),
        intent("journal", { text: STRING }),
      ],
    },
  },
  note: STRING,
});

const HEALTH_SCHEMA = strictObject({ ok: { type: "boolean", const: true } });

function intent(
  kind: string,
  properties: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return strictObject({ kind: { type: "string", const: kind }, ...properties });
}

function strictObject(
  properties: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

export const onlyForTesting = {
  PriorityQueue,
  childEnv,
  codexArgs,
  codexEffort,
  executable,
  authenticationFailure,
  json,
  retryable,
  reportReaderConfig,
  run,
  schema: JSON_OBJECT_SCHEMA,
};

export type OnlyForTesting = { RunTask: RunTask; Priority: Priority };
