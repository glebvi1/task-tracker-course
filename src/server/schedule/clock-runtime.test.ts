import { afterEach, describe, expect, it, vi } from "vitest";

import { startScheduler } from "./clock.ts";

const jobs = vi.hoisted(() => ({
  runGoogle: vi.fn<(day: string) => Promise<void>>(() => Promise.resolve()),
  runRecurring: vi.fn<(day: string) => Promise<void>>(() => Promise.resolve()),
  runMorning: vi.fn<() => Promise<void>>(),
  runNudge: vi.fn<() => Promise<void>>(),
  runEvening: vi.fn<() => Promise<void>>(),
  runReminders: vi.fn<() => Promise<void>>(),
  runWeekly: vi.fn<() => Promise<void>>(),
  runMonthly: vi.fn<() => Promise<void>>(),
}));
vi.mock(import("#src/server/schedule/jobs.ts"), () => jobs);

describe(startScheduler, () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.each(["2026-10-15T18:30:00.000Z", "2026-11-01T19:00:00.000Z"])(
    "в %s выполняет только Google и повторения",
    async (at) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(at));
      const stop = startScheduler();
      try {
        await vi.advanceTimersByTimeAsync(60_000);
        expect(jobs.runGoogle).toHaveBeenCalledWith(at.slice(0, 10));
        expect(jobs.runRecurring).toHaveBeenCalledWith(at.slice(0, 10));
        for (const forbidden of [
          jobs.runMorning,
          jobs.runNudge,
          jobs.runEvening,
          jobs.runReminders,
          jobs.runWeekly,
          jobs.runMonthly,
        ]) {
          expect(forbidden).not.toHaveBeenCalled();
        }
      } finally {
        stop();
      }
    },
  );
});
