import { describe, expect, it, vi } from "vitest";

import { healthSnapshot } from "./health.ts";

const probe = vi.hoisted(() => ({
  database: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
  model: vi.fn<() => Promise<never>>(),
}));
vi.mock(import("#src/server/db.ts"), () => ({ dbHealthy: probe.database }));
vi.mock(import("#src/server/llm/provider.ts"), () => ({
  llmHealth: probe.model,
}));

describe(healthSnapshot, () => {
  it("показывает отключённый ИИ и проверяет только БД", async () => {
    const health = await healthSnapshot();
    expect(health).toMatchObject({
      ok: true,
      core: { ok: true, database: "ok" },
      llm: { ok: false, status: "disabled" },
    });
    expect(probe.database).toHaveBeenCalledTimes(1);
    expect(probe.model).not.toHaveBeenCalled();
  });
});
