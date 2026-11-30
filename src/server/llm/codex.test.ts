import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { config } from "#src/server/config.ts";
import { ok } from "#src/server/result.ts";

import { onlyForTesting, type OnlyForTesting } from "./codex.ts";

const {
  PriorityQueue,
  childEnv,
  codexArgs,
  codexEffort,
  executable,
  json,
  reportReaderConfig,
  retryable,
  run,
  schema,
} = onlyForTesting;

type CodexTest = OnlyForTesting;

describe(executable, () => {
  it("обходит npm .cmd через JS-entry и сохраняет TOML-аргументы", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "codex-shim-"));
    try {
      const shim = path.join(root, "codex.cmd");
      const entry = path.join(
        root,
        "node_modules",
        "@openai",
        "codex",
        "bin",
        "codex.js",
      );
      await mkdir(path.dirname(entry), { recursive: true });
      await Promise.all([
        writeFile(shim, "@echo off", "utf8"),
        writeFile(entry, "", "utf8"),
      ]);

      const command = await executable(
        shim,
        ["-c", 'mcp.args=["C:\\\\one","C:\\\\two"]'],
        "win32",
      );

      expect(command).toStrictEqual({
        bin: process.execPath,
        args: [entry, "-c", 'mcp.args=["C:\\\\one","C:\\\\two"]'],
        shell: false,
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});

describe(codexArgs, () => {
  it("запускает capture без shell и со схемой ответа", () => {
    const task: CodexTest["RunTask"] = {
      dir: "C:\\workspace",
      prompt: "разбери запись",
      effort: "low",
      priority: "high",
      outputSchema: { type: "object" },
    };

    expect(codexArgs(task, "answer.txt", "schema.json")).toStrictEqual([
      "exec",
      "--output-last-message",
      "answer.txt",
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
      'model_reasoning_effort="low"',
      "--config",
      "features.shell_tool=false",
      "--config",
      "agents.enabled=false",
      "--output-schema",
      "schema.json",
      "-",
    ]);
  });

  it("отключает shell отчёта и подключает reader только к workspace прогона", () => {
    const task: CodexTest["RunTask"] = {
      dir: "/workspace",
      prompt: "прочитай task.md",
      effort: "high",
      priority: "low",
      readerRoot: "/workspace",
    };
    const args = codexArgs(task, "answer.txt", "schema.json");

    expect(args).toContain("features.shell_tool=false");
    expect(args).toContain("agents.enabled=false");
    expect(args).toContain("read-only");
    expect(args).not.toContain("--output-schema");
    expect(args).toContain("mcp_servers.report_reader.required=true");
    expect(args).toContain(
      'mcp_servers.report_reader.enabled_tools=["list","read"]',
    );
    expect(args.join("\n")).toContain('"/workspace"');
    expect(args.at(-1)).toBe("-");
  });

  it("не подключает MCP-reader к capture", () => {
    const task: CodexTest["RunTask"] = {
      dir: "/workspace",
      prompt: "разбери запись",
      effort: "low",
      priority: "high",
      outputSchema: { type: "object" },
    };

    expect(
      codexArgs(task, "answer.txt", "schema.json").join("\n"),
    ).not.toContain("mcp_servers");
  });

  it("совмещает структурированный ответ с безопасным reader отчёта", () => {
    const task: CodexTest["RunTask"] = {
      dir: "/workspace",
      prompt: "собери отчёт по материалам",
      effort: "high",
      priority: "low",
      outputSchema: { type: "object" },
      readerRoot: "/report-materials",
    };
    const args = codexArgs(task, "answer.txt", "schema.json");

    expect(args).toContain("--output-schema");
    expect(args).toContain("schema.json");
    expect(args).toContain("mcp_servers.report_reader.required=true");
    expect(args.join("\n")).toContain('"/report-materials"');
  });
});

describe(reportReaderConfig, () => {
  it("передаёт скрипт и корень отдельными TOML-аргументами без shell", () => {
    const config = reportReaderConfig('C:\\report "one"');
    const joined = config.join("\n");

    expect(joined).toContain("mcp_servers.report_reader.command=");
    expect(joined).toContain("report-reader.ts");
    expect(joined).toContain('C:\\\\report \\"one\\"');
    expect(joined).not.toContain("shell");
  });
});

describe(childEnv, () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("передаёт только системный минимум и CODEX_HOME, но не секреты сервера", () => {
    vi.stubEnv("DATABASE_URL", "postgres://secret");
    vi.stubEnv("OPENAI_API_KEY", "sk-secret");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "telegram-secret");

    const env = childEnv();

    expect(env.CODEX_HOME).toBe(config.llm.codex.home);
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.TELEGRAM_BOT_TOKEN).toBeUndefined();
  });
});

describe(PriorityQueue, () => {
  it("выполняет по одному и ставит capture перед ещё не начатым отчётом", async () => {
    const queue = new PriorityQueue();
    const order: string[] = [];
    let active = 0;
    let maximumActive = 0;
    let releaseFirst = function pending(): void {};
    let markFirstStarted = function pending(): void {};
    const firstGate = new Promise<void>(function wait(resolve) {
      releaseFirst = resolve;
    });
    const firstStarted = new Promise<void>(function wait(resolve) {
      markFirstStarted = resolve;
    });

    const first = queue.run("low", async function firstReport() {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      order.push("первый отчёт");
      markFirstStarted();
      await firstGate;
      active -= 1;
      return ok("первый отчёт");
    });
    await firstStarted;
    const second = queue.run("low", function secondReport() {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      order.push("второй отчёт");
      active -= 1;
      return Promise.resolve(ok("второй отчёт"));
    });
    const capture = queue.run("high", function speechCapture() {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      order.push("разбор речи");
      active -= 1;
      return Promise.resolve(ok("разбор речи"));
    });

    releaseFirst();
    await Promise.all([first, second, capture]);

    expect(order).toStrictEqual([
      "первый отчёт",
      "разбор речи",
      "второй отчёт",
    ]);
    expect(maximumActive).toBe(1);
  });
});

describe(json, () => {
  it("разбирает JSON из output-last-message", () => {
    expect(json('{"intents":[],"note":"понял"}')).toStrictEqual(
      ok({ intents: [], note: "понял" }),
    );
  });

  it("возвращает ожидаемую ошибку вместо исключения", () => {
    const reply = json("не json");
    expect(reply.ok).toBe(false);
    expect(!reply.ok && reply.error).toContain("не JSON");
  });

  it("убирает nullable-поля строгой схемы перед доменной валидацией", () => {
    expect(
      json(
        '{"intents":[{"kind":"complete-task","taskId":"t1","log":null}],"note":""}',
      ),
    ).toStrictEqual(
      ok({
        intents: [{ kind: "complete-task", taskId: "t1" }],
        note: "",
      }),
    );
  });
});

describe("capture schema", () => {
  it("строгая на каждом уровне и описывает все виды намерений", () => {
    const rendered = JSON.stringify(schema);
    const objects = rendered.match(/"type":"object"/g) ?? [];
    const sealed = rendered.match(/"additionalProperties":false/g) ?? [];
    const required = rendered.match(/"required":\[/g) ?? [];

    // Корневая envelope + десять вариантов intent. У каждого объекта — закрытый
    // набор свойств и полный `required`, как требует Structured Outputs.
    expect(objects).toHaveLength(11);
    expect(sealed).toHaveLength(objects.length);
    expect(required).toHaveLength(objects.length);
    expect(rendered).toContain('"const":"create-task"');
    expect(rendered).toContain('"const":"journal"');
  });
});

describe(retryable, () => {
  it("повторяет только транзиентные отказы", () => {
    expect(retryable("Codex вышел с кодом 1: HTTP 429 rate limit")).toBe(true);
    expect(retryable("Codex вышел с кодом 1: HTTP 503 overloaded")).toBe(true);
    expect(retryable("Codex вернул пустой ответ")).toBe(true);
  });

  it("не повторяет таймаут, отсутствие CLI и ошибку авторизации", () => {
    expect(retryable("Codex не уложился в 300000 мс")).toBe(false);
    expect(retryable("не удалось запустить «codex»: ENOENT")).toBe(false);
    expect(retryable("Codex вышел с кодом 1: 401 unauthorized")).toBe(false);
    expect(
      retryable("Codex отклонил авторизацию (401 token_invalidated)"),
    ).toBe(false);
  });
});

describe(codexEffort, () => {
  it("переводит Claude-only max в наибольшее усилие Codex", () => {
    expect(codexEffort("max")).toBe("xhigh");
    expect(codexEffort("low")).toBe("low");
  });
});

describe(run, () => {
  it("передаёт промпт через stdin без shell-интерполяции", async () => {
    const reply = await run(
      process.execPath,
      [
        "-e",
        "process.stdin.on('data', function (x) { process.stdout.write(x); });",
      ],
      {
        cwd: process.cwd(),
        timeoutMs: 2000,
        env: {},
        stdin: "кавычки: ` $() & | ;",
      },
    );

    expect(reply).toStrictEqual(ok("кавычки: ` $() & | ;"));
  });

  it("убивает по таймауту всё дерево и лишь потом освобождает очередь", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "codex-timeout-"));
    const heartbeat = path.join(root, "heartbeat");
    const grandchild = `
      const { appendFileSync } = require("node:fs");
      setInterval(function beat() { appendFileSync(${JSON.stringify(heartbeat)}, "x"); }, 25);
    `;
    const parent = `
      const { spawn } = require("node:child_process");
      spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" });
      setInterval(function wait() {}, 10000);
    `;
    try {
      const reply = await run(process.execPath, ["-e", parent], {
        cwd: process.cwd(),
        timeoutMs: 500,
        env: {},
        stdin: "",
      });

      expect(reply.ok).toBe(false);
      expect(!reply.ok && reply.error).toContain("не уложился");
      await wait(100);
      const stopped = await readFile(heartbeat, "utf8");
      await wait(200);
      await expect(readFile(heartbeat, "utf8")).resolves.toBe(stopped);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("обрабатывает отсутствующий .cmd без необработанного EPIPE", async () => {
    const reply = await run("tracker-definitely-missing-codex.cmd", [], {
      cwd: process.cwd(),
      timeoutMs: 2000,
      env: childEnv(),
      stdin: "промпт",
    });

    expect(reply.ok).toBe(false);
    expect(!reply.ok && reply.error).toMatch(/не удалось|вышел с кодом/);
  });

  it("не теряет маркер отозванного токена за длинным stderr", async () => {
    const script = [
      'process.stderr.write("401 token_invalidated\\n");',
      'process.stderr.write("x".repeat(20000));',
      "process.exit(1);",
    ].join("");
    const reply = await run(process.execPath, ["-e", script], {
      cwd: process.cwd(),
      timeoutMs: 2000,
      env: {},
      stdin: "",
    });

    expect(reply).toStrictEqual({
      ok: false,
      error: "Codex отклонил авторизацию (401 token_invalidated)",
    });
  });
});
