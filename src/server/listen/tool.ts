/* eslint-disable n/no-process-env --
   дочернему процессу собирается СВОЁ окружение, а не читается настройка (для этого есть
   `config.ts`): поимённо ровно то, без чего `yt-dlp` и `ffmpeg` стартуют на Linux и Windows */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

// Запуск внешних инструментов обработки: `yt-dlp`, `ffmpeg`, `ffprobe`. Отличие от запуска
// агента (`#src/server/llm/agent.ts`) — в сторожах: скачивание трёхчасового выпуска законно
// идёт час, поэтому общий таймаут здесь бессмыслен, а вот тишина без прогресса дольше
// нескольких минут — верный признак зависшего источника.

export interface ToolRun {
  code: number | null;
  stdout: string;
  /** Хвост stderr: для разбора ошибки и лога хватает конца, а многочасовой вывод не копится. */
  stderr: string;
  ended: "exit" | "quiet" | "aborted" | "not-started";
}

export interface ToolOptions {
  signal: AbortSignal;
  /** Сколько процесс может молчать (без прогресса), прежде чем его убьют. */
  quietMs: number;
  /** Строка вывода; `true` — это движение вперёд, и сторож тишины перезапускается. */
  onLine?: (line: string) => boolean;
  /** Копить stdout целиком — для JSON-ответа `yt-dlp -J` и `ffprobe`. */
  collect?: boolean;
}

const STDERR_TAIL = 64 * 1024;

export function runTool(
  command: readonly string[],
  args: readonly string[],
  options: ToolOptions,
): Promise<ToolRun> {
  const bin = command.at(0);
  const prefix = command.slice(1);
  return new Promise(function started(resolve) {
    if (bin === undefined || options.signal.aborted) {
      resolve({ code: null, stdout: "", stderr: "", ended: "aborted" });
      return;
    }
    const child = spawn(bin, [...prefix, ...args], {
      env: toolEnv(),
      stdio: ["ignore", "pipe", "pipe"],
      // Своя группа процессов на Linux: `yt-dlp` запускает `node` и `ffmpeg`, и убивать
      // надо всех разом. На Windows `detached` отрывает процесс от консоли — там дерево
      // гасит `taskkill /T`.
      detached: process.platform !== "win32",
      windowsHide: true,
    });

    const out: Buffer[] = [];
    let errTail = "";
    let settled = false;
    let ended: ToolRun["ended"] = "exit";

    function finish(run: ToolRun): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(quiet);
      options.signal.removeEventListener("abort", abort);
      resolve(run);
    }

    let quiet = setTimeout(silence, options.quietMs);
    function silence(): void {
      ended = "quiet";
      killTree(child);
    }
    function abort(): void {
      ended = "aborted";
      killTree(child);
    }
    options.signal.addEventListener("abort", abort, { once: true });

    function line(text: string): void {
      if (options.onLine?.(text) === true) {
        clearTimeout(quiet);
        quiet = setTimeout(silence, options.quietMs);
      }
    }

    if (options.collect === true) {
      child.stdout.on("data", function chunk(part: Buffer) {
        out.push(part);
      });
    }
    createInterface({ input: child.stdout }).on("line", line);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", function chunk(part: string) {
      errTail = (errTail + part).slice(-STDERR_TAIL);
    });
    createInterface({ input: child.stderr }).on("line", line);

    child.on("error", function failed(e: Error) {
      finish({
        code: null,
        stdout: "",
        stderr: e.message,
        ended: "not-started",
      });
    });
    child.on("close", function closed(code: number | null) {
      finish({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: errTail,
        ended,
      });
    });
  });
}

function killTree(child: ChildProcess): void {
  const { pid } = child;
  if (pid === undefined || child.exitCode !== null) {
    return;
  }
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Группа уже исчезла между проверкой и сигналом — добиваем сам процесс на всякий случай.
    child.kill("SIGKILL");
  }
}

/**
 * Окружение инструмента — поимённый список, а не копия родительского: там лежат
 * `DATABASE_URL`, токен бота и ключи, а `yt-dlp` исполняет JavaScript чужих сайтов.
 */
function toolEnv(): NodeJS.ProcessEnv {
  const passed: NodeJS.ProcessEnv = {
    // Python на Windows иначе пишет в консольной кодировке и калечит кириллицу в названиях.
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
  };
  for (const name of [
    "PATH",
    "Path",
    "PATHEXT",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "TZ",
    "XDG_CACHE_HOME",
    "SSL_CERT_FILE",
  ]) {
    const x = process.env[name];
    if (x !== undefined) {
      passed[name] = x;
    }
  }
  return passed;
}
