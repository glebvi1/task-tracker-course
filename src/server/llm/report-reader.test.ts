import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { onlyForTesting, reportReader } from "./report-reader.ts";

const { record, rpc } = onlyForTesting;

describe("report reader MCP", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "tracker-report-reader-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  describe(reportReader, () => {
    it("показывает и читает только обычные файлы внутри корня", async () => {
      await mkdir(path.join(root, "context"));
      await writeFile(path.join(root, "task.md"), "задание", "utf8");
      await writeFile(path.join(root, "context", "me.md"), "контекст", "utf8");

      const reader = await reportReader(root);

      await expect(reader.list()).resolves.toStrictEqual([
        "context/me.md",
        "task.md",
      ]);
      await expect(reader.read("context/me.md")).resolves.toBe("контекст");
    });

    it("отбивает `..`, абсолютный путь и соседа с общим префиксом", async () => {
      const outside = `${root}-outside`;
      await mkdir(outside);
      await writeFile(path.join(outside, "auth.json"), "секрет", "utf8");
      const reader = await reportReader(root);

      await expect(reader.read("../auth.json")).rejects.toThrow(/корень/);
      await expect(
        reader.read(path.join(outside, "auth.json")),
      ).rejects.toThrow(/относительный/);
      await expect(
        reader.read(path.relative(root, path.join(outside, "auth.json"))),
      ).rejects.toThrow(/корень/);

      await rm(outside, { recursive: true, force: true });
    });

    it("не показывает и не читает символическую ссылку наружу", async () => {
      const outside = await mkdtemp(
        path.join(tmpdir(), "tracker-report-secret-"),
      );
      await writeFile(path.join(outside, "auth.json"), "секрет", "utf8");
      const link = path.join(root, "outside");
      const type = process.platform === "win32" ? "junction" : "dir";
      await symlink(outside, link, type);
      const reader = await reportReader(root);

      await expect(reader.list()).resolves.toStrictEqual([]);
      await expect(reader.read("outside/auth.json")).rejects.toThrow(/корень/);

      await rm(outside, { recursive: true, force: true });
    });
  });

  describe(rpc, () => {
    it("объявляет только list/read и выполняет чтение через MCP", async () => {
      await writeFile(path.join(root, "task.md"), "прочитай меня", "utf8");
      const reader = await reportReader(root);

      const listed = await rpc(
        reader,
        '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
      );
      const read = await rpc(
        reader,
        '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read","arguments":{"path":"task.md"}}}',
      );
      const escaped = await rpc(
        reader,
        '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"read","arguments":{"path":"../auth.json"}}}',
      );

      expect(JSON.stringify(listed)).toContain('"name":"list"');
      expect(JSON.stringify(listed)).toContain('"name":"read"');
      expect(JSON.stringify(listed)).not.toContain("shell");
      expect(JSON.stringify(read)).toContain("прочитай меня");
      expect(JSON.stringify(escaped)).toContain('"isError":true');
      expect(JSON.stringify(escaped)).not.toContain(root);
    });
  });

  describe(record, () => {
    it("сужает только обычные JSON-объекты", () => {
      expect(record({ method: "ping" })).toBe(true);
      expect(record(null)).toBe(false);
      expect(record([])).toBe(false);
      expect(record("ping")).toBe(false);
    });
  });
});
