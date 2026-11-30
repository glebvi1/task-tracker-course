import { describe, expect, it } from "vitest";

import type { LlmHealth } from "#src/server/llm/provider.ts";

import { onlyForTesting } from "./health.ts";

const { readinessWith, snapshotWith } = onlyForTesting;

describe(readinessWith, () => {
  it("проверяет только core", async () => {
    await expect(
      readinessWith(() => Promise.resolve(true)),
    ).resolves.toMatchObject({
      ok: true,
      database: "ok",
    });
    await expect(
      readinessWith(() => Promise.resolve(false)),
    ).resolves.toMatchObject({
      ok: false,
      database: "unavailable",
    });
  });
});

describe(snapshotWith, () => {
  it("отделяет здоровый core от недоступной LLM", async () => {
    const health = await snapshotWith(
      () => Promise.resolve(true),
      () => Promise.resolve(modelHealth(false, "unauthorized")),
    );

    expect(health.ok).toBe(true);
    expect(health.core).toStrictEqual({ ok: true, database: "ok" });
    expect(health.llm).toMatchObject({
      ok: false,
      status: "unauthorized",
    });
  });

  it("помечает core нездоровым при потере Postgres", async () => {
    const health = await snapshotWith(
      () => Promise.resolve(false),
      () => Promise.resolve(modelHealth(true, "ok")),
    );

    expect(health.ok).toBe(false);
    expect(health.core).toStrictEqual({
      ok: false,
      database: "unavailable",
    });
    expect(health.llm.ok).toBe(true);
  });
});

function modelHealth(ok: boolean, status: LlmHealth["status"]): LlmHealth {
  return {
    ok,
    provider: "codex",
    status,
    checkedAt: "2026-08-29T20:00:00.000Z",
    cached: false,
  };
}
