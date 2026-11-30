/* eslint-disable n/no-process-env --
   дочернему процессу собирается СВОЁ окружение, а не читается настройка (для этого есть
   `config.ts`). Берём поимённо ровно то, без чего CLI не стартует: PATH — найти бинарь,
   HOME — положить служебный каталог, SystemRoot и прочее на Windows. */
import { spawn } from "node:child_process";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { config } from "#src/server/config.ts";
import { newId } from "#src/server/db.ts";
import { err, errorText, ok, type Result } from "#src/server/result.ts";

import { codexEnabled, runCodexAgent } from "./codex.ts";
import type { Effort } from "./provider.ts";

// Второй способ обращения к Claude — не запросом, а АГЕНТОМ: `claude --print` в отдельном
// процессе, с рабочей директорией, инструментами чтения и правом самому решать, что из
// материалов ему нужно.
//
// Зачем два транспорта, а не один. Разбор речи (`provider.ts`) — работа на точность за
// полсекунды: вход маленький, форма ответа задана схемой, лишний процесс там стоил бы
// холодного старта на каждую голосовуху. Отчёт — наоборот: контекста могут быть сотни
// килобайт, и складывать их в одно тело запроса значит платить за всё сразу, даже за то,
// что к сегодняшнему дню отношения не имеет. Агент получает ЗАДАНИЕ СО ССЫЛКАМИ на файлы и
// читает только те, которые ему для разбора действительно понадобились.
//
// Авторизация та же, что у прямых запросов, — долгоживущий OAuth-токен Claude Code
// (`claude setup-token`). Ключ API не поддержан здесь ровно по той же причине, что и там:
// два способа входа означали бы две ветки отказа.

/** Файл-источник в рабочей директории прогона. Путь относительный — им и ссылаются. */
export interface Source {
  /** Относительный путь внутри директории прогона, например `context/me.md`. */
  readonly path: string;
  readonly text: string;
}

export interface AgentTask {
  /**
   * Текст задания. Кладётся в `task.md` и должен ССЫЛАТЬСЯ на источники путями, а не
   * повторять их содержимое: в этом весь смысл агента.
   */
  readonly task: string;
  /** Материалы, которые агент прочитает сам — если решит, что они нужны. */
  readonly sources: readonly Source[];
  /** Системный промпт: роль и правила письма. */
  readonly system: string;
  readonly effort?: Effort;
  /** Строгая форма финального ответа Codex; Claude получает ту же форму как инструкцию. */
  readonly outputSchema?: Readonly<Record<string, unknown>>;
}

/** Имя файла задания. Ровно его агенту и велят прочитать первым. */
const TASK_FILE = "task.md";

/**
 * Инструменты агента: только чтение и только внутри директории прогона. Правок он не делает —
 * результат отдаётся текстом, — а `Bash` в контейнере с боевой базой не нужен никому.
 */
const TOOLS = "Read,Glob,Grep";

/** Настроен ли выбранный агент. */
export function agentEnabled(): boolean {
  return config.llm.provider === "codex"
    ? codexEnabled()
    : config.llm.claude.oauthToken !== "";
}

/**
 * Раскладывает материалы на диск, запускает агента и возвращает его финальный текст.
 * Не бросает: отказ агента — ожидаемый исход, как и отказ сети у прямого запроса.
 */
export async function runAgent(task: AgentTask): Promise<Result<string>> {
  if (!agentEnabled()) {
    const missing =
      config.llm.provider === "codex"
        ? `нет ${path.join(config.llm.codex.home, "auth.json")}`
        : "нет ANTHROPIC_OAUTH_TOKEN";
    return err(`агент не сконфигурирован — ${missing}`);
  }

  const dir = path.join(config.llm.agentWorkspace, `run-${newId()}`);
  try {
    await layout(dir, task);
  } catch (e: unknown) {
    return err(`не удалось разложить материалы агента: ${errorText(e)}`);
  }

  const reply =
    config.llm.provider === "codex"
      ? await runCodexAgent(dir, task)
      : await claude(dir, task);

  // Удачный прогон уносит за собой материалы: они восстановимы из базы в любой момент, а
  // копия боевого контекста на диске живёт ровно столько, сколько ей нужно. Провалившийся
  // прогон остаётся — по нему потом видно, ЧТО именно агент читал, когда сорвался.
  if (reply.ok) {
    await rm(dir, { recursive: true, force: true }).catch(function ignore() {
      // Не удалить временную директорию — не повод терять уже готовый разбор.
    });
  } else {
    console.warn(`агент сорвался, материалы прогона остались в ${dir}`);
    await prune(config.llm.agentWorkspace);
  }
  return reply;
}

/**
 * Сколько провалившихся прогонов держим. Они остаются намеренно — по ним видно, ЧТО агент
 * читал, когда сорвался, — но копия личного контекста на диске не должна копиться месяцами:
 * в `context/me/` лежит всё, что человек про себя приложил.
 */
const KEPT_RUNS = 3;

async function prune(root: string): Promise<void> {
  try {
    const runs = (await readdir(root)).filter((name) =>
      name.startsWith("run-"),
    );
    if (runs.length <= KEPT_RUNS) {
      return;
    }
    // Порядок по имени случаен (`newId` — обрезанный uuid), поэтому сортируем по времени
    // создания директории: удалять надо старые, а не первые попавшиеся.
    const dated = await Promise.all(
      runs.map(async function stamped(name) {
        const { birthtimeMs } = await stat(path.join(root, name));
        return { name, at: birthtimeMs };
      }),
    );
    dated.sort((a, b) => b.at - a.at);
    for (const old of dated.slice(KEPT_RUNS)) {
      await rm(path.join(root, old.name), { recursive: true, force: true });
    }
  } catch {
    // Уборка — не то, ради чего стоит терять уже полученный отказ агента.
  }
}

// ─── Рабочая директория ────────────────────────────────────────────────────────

/**
 * Пишет задание и источники. Директории под вложенные пути создаются заранее: имена
 * источников задаёт вызывающий, и `context/projects/…` — нормальный случай, а не ошибка.
 */
async function layout(dir: string, task: AgentTask): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, TASK_FILE), task.task, "utf8");

  for (const source of task.sources) {
    const file = path.join(dir, source.path);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, source.text, "utf8");
  }
}

// ─── Запуск ────────────────────────────────────────────────────────────────────

/**
 * Одна попытка. Транзиентные отказы переигрываются снаружи — здесь только запуск и разбор
 * ответа, чтобы обе половины читались по отдельности.
 */
async function claude(dir: string, task: AgentTask): Promise<Result<string>> {
  const attempts = 2;
  let last = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const reply = await once(dir, task);
    if (reply.ok) {
      return reply;
    }
    last = reply.error;
    if (!retryable(reply.error) || attempt === attempts) {
      break;
    }
    await pause(attempt * 5000);
  }
  return err(last);
}

async function once(dir: string, task: AgentTask): Promise<Result<string>> {
  const { oauthToken, model, bin } = config.llm.claude;
  const { agentTimeoutMs } = config.llm;

  const args = [
    "--print",
    // Ответ разбираем как JSON: нужен не только текст, но и признак ошибки и цена прогона.
    // По тексту одному отличить «агент ответил» от «агент упал в первой же реплике» нельзя.
    "--output-format",
    "json",
    "--model",
    model,
    "--tools",
    TOOLS,
    // `dontAsk` вместо `bypassPermissions`: спрашивать в headless-режиме всё равно некого,
    // но отказ по неразрешённому инструменту остаётся отказом, а не тихим обходом правил.
    "--permission-mode",
    "dontAsk",
    // Сессии не нужны: каждый отчёт — самостоятельный прогон, продолжать нечего.
    "--no-session-persistence",
    // Гасит ВСЕ настройки окружения: CLAUDE.md монорепозитория, скиллы, хуки, плагины,
    // MCP. К разбору дня они отношения не имеют, а голос ментора сбивали бы — рабочая
    // директория лежит внутри репозитория, и автопоиск CLAUDE.md нашёл бы там конвенции
    // кодовой базы. Авторизация под этим флагом работает как обычно (проверено живым
    // прогоном); `--bare` не годится — он принудительно требует ключ API вместо токена.
    "--safe-mode",
    "--system-prompt",
    task.system,
    "--effort",
    task.effort ?? "high",
    "-p",
    [
      `Прочитай ${TASK_FILE} и выполни задание.`,
      responseInstruction(task.outputSchema),
    ].join(" "),
  ];

  let raw: Result<string>;
  try {
    raw = await run(bin, args, {
      cwd: dir,
      timeoutMs: agentTimeoutMs,
      env: childEnv(oauthToken),
    });
  } catch (e: unknown) {
    return err(errorText(e));
  }
  if (!raw.ok) {
    return raw;
  }
  return outcome(raw.value);
}

function responseInstruction(
  outputSchema: Readonly<Record<string, unknown>> | undefined,
): string {
  if (outputSchema === undefined) {
    return [
      "Ответ — только сам текст разбора: без преамбулы, без заголовков",
      "и без пояснений о том, что ты сделал.",
    ].join(" ");
  }
  return [
    "Верни только один валидный JSON без markdown и пояснений.",
    "Он обязан соответствовать этой JSON Schema:",
    JSON.stringify(outputSchema),
  ].join("\n");
}

/** Разбор конверта `--output-format json`. */
function outcome(stdout: string): Result<string> {
  let payload: AgentReply | null;
  try {
    payload = JSON.parse(stdout.trim()) as AgentReply;
  } catch {
    return err(`агент вернул не JSON: ${stdout.slice(0, 300)}`);
  }

  if (payload.is_error === true) {
    const detail = payload.result ?? payload.subtype ?? "без подробностей";
    return err(`агент завершился ошибкой: ${detail.slice(0, 300)}`);
  }
  const text = (payload.result ?? "").trim();
  if (text === "") {
    return err(`агент вернул пустой ответ (${payload.stop_reason ?? "нет"})`);
  }
  // Расход пишем в лог как МЕРУ ПРОГОНА, а не как счёт: токен подписочный, и деньги за эти
  // обращения не списываются — они уходят в лимиты плана. `total_cost_usd` от CLI это оценка
  // «сколько стоило бы по API», и печатать её долларом значило бы врать про биллинг. Но как
  // единица «сколько агент съел» она удобнее числа ходов, поэтому и остаётся.
  if (typeof payload.total_cost_usd === "number") {
    console.log(
      `агент: ${String(payload.num_turns ?? 0)} ходов, ~${payload.total_cost_usd.toFixed(3)} у.е. лимита`,
    );
  }
  return ok(text);
}

/**
 * Запуск процесса без оболочки. Аргументы уходят массивом, а не строкой: в задание попадают
 * заголовки задач и записи дневника, и склейка команды строкой отдала бы их шеллу.
 */
function run(
  bin: string,
  args: readonly string[],
  options: {
    cwd: string;
    timeoutMs: number;
    env: NodeJS.ProcessEnv;
  },
): Promise<Result<string>> {
  return new Promise(function started(resolve) {
    const child = spawn(bin, [...args], {
      cwd: options.cwd,
      env: options.env,
      // Пайпим всё: stdin закрываем сразу, иначе CLI ждёт ввода и висит до таймаута.
      stdio: ["pipe", "pipe", "pipe"],
      // Оболочки нет намеренно, ни на одной платформе. С `shell: true` Node склеивает
      // аргументы в строку без экранирования — и системный промпт с переносами строк,
      // кавычками и кириллицей разъезжается на куски, а CLI жалуется на отсутствие
      // задания. Бинарь исполняется напрямую: и `claude.exe` на Windows, и запуск из
      // npm-пакета в контейнере это позволяют.
    });
    child.stdin.end();

    let out = "";
    let errText = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", function chunk(part: string) {
      out += part;
    });
    child.stderr.on("data", function chunk(part: string) {
      errText += part;
    });

    const killer = setTimeout(function overdue() {
      child.kill("SIGKILL");
      resolve(err(`агент не уложился в ${String(options.timeoutMs)} мс`));
    }, options.timeoutMs);

    child.on("error", function failed(e: Error) {
      clearTimeout(killer);
      resolve(err(`не удалось запустить «${bin}»: ${e.message}`));
    });
    child.on("close", function finished(code: number | null) {
      clearTimeout(killer);
      if (code === 0) {
        resolve(ok(out));
        return;
      }
      const detail = (errText || out).slice(0, 400).trim();
      resolve(err(`агент вышел с кодом ${String(code)}: ${detail}`));
    });
  });
}

/**
 * Окружение дочернего процесса — поимённый список, а не копия родительского. В родительском
 * лежат `DATABASE_URL`, токен бота, ключ Deepgram и пароль входа; агенту из них не нужно
 * ничего, а отдавать их процессу, который читает файлы и пишет ответ прямо в Телеграм, —
 * лишний риск без единой выгоды.
 */
function childEnv(oauthToken: string): NodeJS.ProcessEnv {
  const passed: NodeJS.ProcessEnv = {
    // CLI читает именно это имя. У нас переменная называется по провайдеру
    // (`ANTHROPIC_OAUTH_TOKEN`), потому что тот же токен ходит и в Messages API.
    CLAUDE_CODE_OAUTH_TOKEN: oauthToken,
    // Без `HOME` CLI некуда положить служебный каталог `~/.claude` — он падает на старте.
    HOME: process.env.HOME ?? process.env.USERPROFILE ?? "/root",
  };
  // Без этих переменных процесс не стартует вовсе: PATH ищет бинарь, остальные нужны
  // системным библиотекам Windows. Значения не наши и секретами не являются.
  for (const name of ["PATH", "Path", "SystemRoot", "TEMP", "TMP", "APPDATA"]) {
    const value = process.env[name];
    if (value !== undefined) {
      passed[name] = value;
    }
  }
  return passed;
}

/**
 * Что имеет смысл переигрывать. Отсутствующий бинарь и протухший токен повторять бессмысленно:
 * второй запуск даст ровно тот же отказ, только на десять минут позже.
 */
function retryable(error: string): boolean {
  // Таймаут НЕ переигрываем, хотя он и выглядит транзиентным: вторая попытка удвоила бы
  // ожидание, а на нём висит и телеграм-бот (цикл опроса последовательный), и кнопка в вебе.
  // Отсутствующий бинарь и протухший токен повторять тоже бессмысленно — тот же отказ.
  if (
    /не уложился|не удалось запустить|401|unauthorized|authentication/i.test(
      error,
    )
  ) {
    return false;
  }
  return /429|5\d\d|overloaded|ECONNRESET|ETIMEDOUT|fetch failed|пустой ответ/i.test(
    error,
  );
}

function pause(ms: number): Promise<void> {
  return new Promise(function wait(resolve) {
    setTimeout(resolve, ms);
  });
}

interface AgentReply {
  result?: string;
  is_error?: boolean;
  subtype?: string;
  stop_reason?: string;
  num_turns?: number;
  total_cost_usd?: number;
}

export const onlyForTesting = { outcome, responseInstruction, retryable };
