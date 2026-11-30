import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, assert, describe, expect, it, vi } from "vitest";

import { err, ok, type Result } from "#src/server/result.ts";

describe.sequential("переключение LLM", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("оставляет рабочим прямой транспорт Claude", async () => {
    vi.stubEnv("LLM_PROVIDER", "claude");
    vi.stubEnv("ANTHROPIC_OAUTH_TOKEN", "claude-oauth");
    vi.stubEnv("ANTHROPIC_MODEL", "claude-regression-model");
    const fetchMock = vi.fn<typeof fetch>(function reply() {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            content: [
              {
                type: "text",
                text: '```json\n{"intents":[],"note":"понял"}\n```',
              },
            ],
            stop_reason: "end_turn",
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const { askJson, llmEnabled } = await import("./provider.ts");
    const { agentEnabled } = await import("./agent.ts");

    const reply = await askJson({ system: "правила", user: "запись" });

    expect(llmEnabled()).toBe(true);
    expect(agentEnabled()).toBe(true);
    expect(reply).toStrictEqual({
      ok: true,
      value: { intents: [], note: "понял" },
    });
    const called = fetchMock.mock.calls.at(0);
    expect(called?.[0]).toBe("https://api.anthropic.com/v1/messages");
    expect(called?.[1]?.method).toBe("POST");
    const headers = new Headers(called?.[1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer claude-oauth");
    const body = called?.[1]?.body;
    assert(typeof body === "string");
    expect(body).toContain('"model":"claude-regression-model"');
  });

  it("на Codex не проваливается в Claude и объясняет отсутствие auth.json", async () => {
    const missingHome = path.join(
      tmpdir(),
      `tracker-codex-missing-${crypto.randomUUID()}`,
    );
    vi.stubEnv("LLM_PROVIDER", "codex");
    vi.stubEnv("CODEX_HOME", missingHome);
    vi.stubEnv("ANTHROPIC_OAUTH_TOKEN", "claude-must-not-be-used");
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const { askJson, llmEnabled } = await import("./provider.ts");
    const { agentEnabled } = await import("./agent.ts");

    const reply = await askJson({ system: "правила", user: "запись" });

    expect(llmEnabled()).toBe(false);
    expect(agentEnabled()).toBe(false);
    expect(reply.ok).toBe(false);
    expect(!reply.ok && reply.error).toContain("auth.json");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe.sequential("состояние LLM", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("делает живую пробу один раз и затем возвращает кэш", async () => {
    vi.stubEnv("LLM_PROVIDER", "claude");
    const { onlyForTesting } = await import("./provider.ts");
    const cache = new onlyForTesting.LlmHealthCache();
    const probe = vi.fn<() => Promise<Result<void>>>(() =>
      Promise.resolve(ok(undefined)),
    );

    const live = await cache.status(probe, 1_000);
    const cached = await cache.status(probe, 1_001);

    expect(live).toMatchObject({ ok: true, status: "ok", cached: false });
    expect(cached).toMatchObject({ ok: true, status: "ok", cached: true });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("классифицирует отозванный токен и обновляет короткий кэш", async () => {
    vi.stubEnv("LLM_PROVIDER", "codex");
    const { onlyForTesting } = await import("./provider.ts");
    const cache = new onlyForTesting.LlmHealthCache();
    const probe = vi.fn<() => Promise<Result<void>>>(() =>
      Promise.resolve(err("401 Unauthorized: token_invalidated")),
    );

    const failed = await cache.status(probe, 1_000);
    await cache.status(probe, 300_999);
    await cache.status(probe, 301_000);

    expect(failed).toMatchObject({
      ok: false,
      status: "unauthorized",
      cached: false,
    });
    expect(probe).toHaveBeenCalledTimes(2);
  });
});
