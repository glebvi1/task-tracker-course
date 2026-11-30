import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GoalWeeklyReport } from "#src/domain/model.ts";
import { err, ok, type Result } from "#src/server/result.ts";

const { sendMessage, store } = vi.hoisted(function dependencies() {
  return {
    sendMessage: vi.fn<(text: string) => Promise<Result<number>>>(),
    store: {
      claimGoalReportDelivery:
        vi.fn<(periodStart: string, leaseUntil: string) => Promise<boolean>>(),
      completeGoalReportDelivery:
        vi.fn<(periodStart: string, messageId: number) => Promise<void>>(),
      ensureGoalReportDelivery:
        vi.fn<
          (periodStart: string, reportIds: readonly string[]) => Promise<void>
        >(),
      failGoalReportDelivery:
        vi.fn<(periodStart: string, error: string) => Promise<void>>(),
      goalReportAccessKey: vi.fn<() => Promise<string>>(),
    },
  };
});

vi.mock(import("#src/server/db.ts"), async function database(importOriginal) {
  const actual = await importOriginal();
  return { ...actual, store: { ...actual.store, ...store } };
});
vi.mock(
  import("#src/server/telegram/api.ts"),
  async function telegram(importOriginal) {
    return { ...(await importOriginal()), sendMessage };
  },
);

const { deliverGoalWeeklyReports } = await import("./telegram.ts");

describe(deliverGoalWeeklyReports, () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.ensureGoalReportDelivery.mockResolvedValue(undefined);
    store.completeGoalReportDelivery.mockResolvedValue(undefined);
    store.failGoalReportDelivery.mockResolvedValue(undefined);
    store.goalReportAccessKey.mockResolvedValue("secret");
  });

  it("два тика дают один вызов Telegram для двух horizons", async () => {
    store.claimGoalReportDelivery
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    sendMessage.mockResolvedValue(ok(41));
    const reports = [report("year"), report("month")];

    await expect(deliverGoalWeeklyReports("2026-08-24", reports)).resolves.toBe(
      true,
    );
    await expect(deliverGoalWeeklyReports("2026-08-24", reports)).resolves.toBe(
      false,
    );

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(store.ensureGoalReportDelivery).toHaveBeenCalledWith("2026-08-24", [
      "r-year",
      "r-month",
    ]);
    expect(store.completeGoalReportDelivery).toHaveBeenCalledWith(
      "2026-08-24",
      41,
    );
  });

  it("после отказа повторяет доставку того же bundle", async () => {
    store.claimGoalReportDelivery.mockResolvedValue(true);
    sendMessage
      .mockResolvedValueOnce(err("Telegram временно недоступен"))
      .mockResolvedValueOnce(ok(42));

    await expect(
      deliverGoalWeeklyReports("2026-08-24", [report("year")]),
    ).rejects.toThrow("Telegram временно недоступен");
    await expect(
      deliverGoalWeeklyReports("2026-08-24", [report("year")]),
    ).resolves.toBe(true);

    expect(store.failGoalReportDelivery).toHaveBeenCalledWith(
      "2026-08-24",
      "Telegram временно недоступен",
    );
  });

  it("не создаёт outbox и сообщение, когда оба отчёта пусты", async () => {
    const empty = { ...report("year"), goals: [] };
    await expect(deliverGoalWeeklyReports("2026-08-24", [empty])).resolves.toBe(
      false,
    );
    expect(store.ensureGoalReportDelivery).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

function report(horizon: "month" | "year"): GoalWeeklyReport {
  return {
    id: `r-${horizon}`,
    horizon,
    periodStart: "2026-08-24",
    periodEnd: "2026-08-30",
    cutoffAt: "2026-08-30T18:00:00.000Z",
    generatedAt: "2026-08-30T18:02:00.000Z",
    historyFrom: "2026-08-01",
    headline: "Снимок готов",
    sources: [],
    generation: "complete",
    generationNote: "",
    overview: {
      weeklyOutcome: "Снимок готов",
      nextFocus: "Снять ограничение",
      confirmedProgress: [],
      risks: [],
      activityWithoutResult: [],
      conflicts: [],
      dependencies: [],
      changeVsPreviousWeek: "Первый отчёт",
    },
    projects: [],
    goals: [{} as never],
    suggestedLinks: [],
  };
}
