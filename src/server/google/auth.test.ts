import { generateKeyPair } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, assert, describe, expect, it, vi } from "vitest";

describe("доступ Google только к таблицам", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("получает токен без разрешений Google Calendar", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tracker-sheets-auth-"));
    const keyPath = join(directory, "key.json");
    const { privateKey } = await promisify(generateKeyPair)("rsa", {
      modulusLength: 2048,
    });
    await writeFile(
      keyPath,
      JSON.stringify({
        client_email: "tracker@example.invalid",
        private_key_id: "test-key",
        private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
      }),
    );
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_FILE", keyPath);
    const requests: string[] = [];
    vi.stubGlobal("fetch", (_url: string, options: RequestInit) => {
      assert(options.body instanceof URLSearchParams);
      requests.push(options.body.toString());
      return Promise.resolve(
        Response.json({ access_token: "test-token", expires_in: 3600 }),
      );
    });
    try {
      const { accessToken } = await import("./auth.ts");
      await expect(accessToken()).resolves.toStrictEqual({
        ok: true,
        value: "test-token",
      });
      expect(requests).toHaveLength(1);
      const assertion = new URLSearchParams(requests[0]).get("assertion");
      expect(assertion).not.toBeNull();
      const payload = assertion?.split(".")[1] ?? "";
      const claims: unknown = JSON.parse(
        Buffer.from(payload, "base64url").toString("utf8"),
      );
      expect(claims).toMatchObject({
        scope: "https://www.googleapis.com/auth/spreadsheets.readonly",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
