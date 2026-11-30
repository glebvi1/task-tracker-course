import { dbHealthy } from "#src/server/db.ts";
import type { LlmHealth } from "#src/server/llm/provider.ts";

export interface HealthSnapshot {
  readonly ok: boolean;
  readonly ts: string;
  readonly core: {
    readonly ok: boolean;
    readonly database: "ok" | "unavailable";
  };
  readonly llm: Omit<LlmHealth, "status"> & {
    readonly status: LlmHealth["status"] | "disabled";
  };
}

export interface ReadinessSnapshot {
  readonly ok: boolean;
  readonly ts: string;
  readonly database: "ok" | "unavailable";
}

/** Быстрая readiness-проба зависит только от Postgres, но не от внешних API. */
export async function readinessSnapshot(): Promise<ReadinessSnapshot> {
  return readinessWith(dbHealthy);
}

/** Core определяет HTTP-код; отказ внешней модели показывает деградацию, но не роняет CRUD. */
export async function healthSnapshot(): Promise<HealthSnapshot> {
  return snapshotWith(dbHealthy, () =>
    Promise.resolve({
      ok: false,
      provider: "claude",
      status: "disabled",
      checkedAt: new Date().toISOString(),
      cached: true,
    }),
  );
}

async function snapshotWith(
  coreProbe: () => Promise<boolean>,
  modelProbe: () => Promise<HealthSnapshot["llm"]>,
): Promise<HealthSnapshot> {
  const [database, llm] = await Promise.all([coreProbe(), modelProbe()]);
  return {
    ok: database,
    ts: new Date().toISOString(),
    core: { ok: database, database: database ? "ok" : "unavailable" },
    llm,
  };
}

async function readinessWith(
  coreProbe: () => Promise<boolean>,
): Promise<ReadinessSnapshot> {
  const database = await coreProbe();
  return {
    ok: database,
    ts: new Date().toISOString(),
    database: database ? "ok" : "unavailable",
  };
}

export const onlyForTesting = { readinessWith, snapshotWith };
