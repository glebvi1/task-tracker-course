import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

// Минимальный MCP-сервер для одного прогона отчёта. Он намеренно не получает ни shell,
// ни произвольный корень: единственный аргумент процесса задаёт каталог уже разложенных
// материалов, а наружу торчат только список и чтение обычных файлов внутри него.

const SERVER_NAME = "tracker-report-reader";
const SERVER_VERSION = "1.0.0";
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const MAX_FILE_BYTES = 2 * 1024 * 1024;

if (mainModule()) {
  void main();
}

async function main(): Promise<void> {
  const rawRoot = process.argv.at(2);
  if (rawRoot === undefined || rawRoot.trim() === "") {
    console.error("report reader: не передан корень материалов");
    process.exitCode = 2;
    return;
  }

  const reader = await reportReader(rawRoot);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === "") {
      continue;
    }
    const reply = await rpc(reader, line);
    if (reply !== null) {
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
  }
}

export interface ReportReader {
  readonly list: () => Promise<readonly string[]>;
  readonly read: (relative: string) => Promise<string>;
}

/** Создаёт reader и фиксирует канонический корень до обработки недоверенных путей. */
export async function reportReader(root: string): Promise<ReportReader> {
  const resolvedRoot = await realpath(path.resolve(root));
  return {
    list() {
      return filesWithin(resolvedRoot);
    },
    read(relative) {
      return readWithin(resolvedRoot, relative);
    },
  };
}

async function filesWithin(root: string): Promise<string[]> {
  const found: string[] = [];
  await walk(root, "", found);
  return found.sort((a, b) => a.localeCompare(b));
}

async function walk(
  root: string,
  relativeDir: string,
  found: string[],
): Promise<void> {
  const dir = path.join(root, relativeDir);
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const relative = path.join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      await walk(root, relative, found);
    } else if (entry.isFile()) {
      // MCP показывает платформонезависимые пути: ими же модель затем вызывает `read`.
      found.push(relative.split(path.sep).join("/"));
    }
    // Символические ссылки пропускаются: даже ссылка, созданная внутри корня, может вести
    // к `auth.json` или любому другому файлу снаружи.
  }
}

async function readWithin(root: string, relative: string): Promise<string> {
  const candidate = lexicalFile(root, relative);
  const actual = await realpath(candidate);
  if (!contained(root, actual)) {
    throw new Error("путь выходит за корень материалов");
  }

  const details = await stat(actual);
  if (!details.isFile()) {
    throw new Error("путь не указывает на обычный файл");
  }
  if (details.size > MAX_FILE_BYTES) {
    throw new Error(
      `файл больше ${String(MAX_FILE_BYTES)} байт — сузь материал отчёта`,
    );
  }
  return readFile(actual, "utf8");
}

function lexicalFile(root: string, relative: string): string {
  if (
    relative.trim() === "" ||
    relative.includes("\0") ||
    path.isAbsolute(relative)
  ) {
    throw new Error("нужен относительный путь к файлу");
  }
  const candidate = path.resolve(root, relative);
  if (!contained(root, candidate)) {
    throw new Error("путь выходит за корень материалов");
  }
  return candidate;
}

function contained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

// ─── JSON-RPC / MCP ───────────────────────────────────────────────────────────

interface RpcReply {
  readonly jsonrpc: "2.0";
  readonly id: unknown;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

async function rpc(
  reader: ReportReader,
  line: string,
): Promise<RpcReply | null> {
  let request: unknown;
  try {
    request = JSON.parse(line);
  } catch {
    return failure(null, -32700, "невалидный JSON");
  }

  const method = field(request, "method");
  const id = field(request, "id");
  if (typeof method !== "string") {
    return failure(id ?? null, -32600, "невалидный JSON-RPC запрос");
  }
  // Notifications не имеют `id` и не ждут ответа.
  if (id === undefined) {
    return null;
  }

  try {
    switch (method) {
      case "initialize": {
        const params = field(request, "params");
        const requested = field(params, "protocolVersion");
        return success(id, {
          protocolVersion:
            typeof requested === "string"
              ? requested
              : DEFAULT_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions: [
            "Сначала прочитай task.md через read.",
            "list показывает доступные материалы; read принимает только путь из этого списка.",
            "Других источников у отчёта нет.",
          ].join(" "),
        });
      }
      case "ping": {
        return success(id, {});
      }
      case "tools/list": {
        return success(id, { tools: TOOLS });
      }
      case "tools/call": {
        return success(id, await callTool(reader, field(request, "params")));
      }
      default: {
        return failure(id, -32601, "метод не поддерживается");
      }
    }
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    return success(id, toolError(message));
  }
}

async function callTool(
  reader: ReportReader,
  params: unknown,
): Promise<unknown> {
  const name = field(params, "name");
  const args = field(params, "arguments");
  if (name === "list") {
    const files = await reader.list();
    return toolText(files.length === 0 ? "(материалов нет)" : files.join("\n"));
  }
  if (name === "read") {
    const relative = field(args, "path");
    if (typeof relative !== "string") {
      return toolError("read требует строковый `path`");
    }
    return toolText(await reader.read(relative));
  }
  return toolError("неизвестный инструмент");
}

function field(x: unknown, name: string): unknown {
  return record(x) ? x[name] : undefined;
}

function record(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

function success(id: unknown, result: unknown): RpcReply {
  return { jsonrpc: "2.0", id, result };
}

function failure(id: unknown, code: number, message: string): RpcReply {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolText(text: string): unknown {
  return { content: [{ type: "text", text }] };
}

function toolError(text: string): unknown {
  return { content: [{ type: "text", text }], isError: true };
}

const TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const TOOLS = [
  {
    name: "list",
    description: "Список относительных путей материалов текущего отчёта.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
    annotations: TOOL_ANNOTATIONS,
  },
  {
    name: "read",
    description:
      "Читает один текстовый материал текущего отчёта по относительному пути из list.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: TOOL_ANNOTATIONS,
  },
] as const;

function mainModule(): boolean {
  const entry = process.argv.at(1);
  return (
    entry !== undefined &&
    pathToFileURL(path.resolve(entry)).href === import.meta.url
  );
}

export const onlyForTesting = { record, rpc };
