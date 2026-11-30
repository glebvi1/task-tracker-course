import { describe, expect, it } from "vitest";

import type { Day, Task } from "#src/domain/model.ts";

import {
  applyPlan,
  planEligible,
  planWeek,
  weekChanges,
  weekPicked,
} from "./planning.tsx";

describe(applyPlan, () => {
  it("день: проставляет выбранный день всем задачам", async () => {
    const client = recorder();
    await applyPlan({ goal: "day", day: "2026-07-26" }, ["t1", "t2"], client);
    expect(client.updates).toStrictEqual([
      { id: "t1", patch: { plannedFor: "2026-07-26" } },
      { id: "t2", patch: { plannedFor: "2026-07-26" } },
    ]);
    expect(client.plans).toStrictEqual([]);
  });

  it("неделя: передаёт полный состав одной серверной команде", async () => {
    const client = recorder();
    await applyPlan({ goal: "week", week: "2026-07-25" }, ["t1", "t2"], client);
    expect(client.plans).toStrictEqual([
      { week: "2026-07-20", taskIds: ["t1", "t2"] },
    ]);
    expect(client.updates).toStrictEqual([]);
  });

  it("подтверждает пустую неделю, отличая её от неподтверждённой", async () => {
    const client = recorder();
    await applyPlan({ goal: "week", week: "2026-07-20" }, [], client);
    expect(client.plans).toStrictEqual([{ week: "2026-07-20", taskIds: [] }]);
    expect(client.updates).toStrictEqual([]);
  });

  it("возвращает ошибку подтверждения без частичных клиентских изменений", async () => {
    const client = recorder();
    client.confirmWeekPlan = function failed() {
      return Promise.reject(new Error("conflict"));
    };
    await expect(
      applyPlan({ goal: "week", week: "2026-07-20" }, ["t1"], client),
    ).rejects.toThrow("conflict");
    expect(client.updates).toStrictEqual([]);
    expect(client.plans).toStrictEqual([]);
  });
});

describe(weekPicked, () => {
  it("выбирает живые задачи календарной недели с датой и без дня", () => {
    const tasks: Task[] = [
      { ...task("date", "p1"), plannedFor: "2026-11-04" },
      { ...task("week", "p1"), plannedWeek: "2026-11-02" },
      { ...task("done", "p1"), plannedWeek: "2026-11-02", status: "done" },
      { ...task("other", "p1"), plannedWeek: "2026-11-09" },
      { ...task("legacy", "p1"), sprintId: "old" },
    ];
    expect([...weekPicked(tasks, "2026-11-04")]).toStrictEqual([
      "date",
      "week",
    ]);
  });
});

describe(weekChanges, () => {
  const own: Task = { ...task("own", "p1"), plannedWeek: "2026-11-02" };
  const outside = task("outside", "p1");
  it("делит на добавляемые, снимаемые и остающиеся задачи", () => {
    const changes = weekChanges(
      [own, outside],
      "2026-11-04",
      new Set(["outside"]),
    );
    expect(changes.add).toStrictEqual([outside]);
    expect(changes.drop).toStrictEqual([own]);
    expect(changes.keep).toStrictEqual([]);
    expect(
      weekChanges([own, outside], "2026-11-04", new Set(["own"])),
    ).toStrictEqual({ add: [], drop: [], keep: [own] });
  });
  it("не снимает неделю с завершённых задач", () => {
    const done: Task = { ...own, status: "done" };
    expect(weekChanges([done], "2026-11-04", new Set())).toStrictEqual({
      add: [],
      drop: [],
      keep: [],
    });
  });
});

describe(planWeek, () => {
  it("выбирает любую календарную неделю без создания спринта", () => {
    expect(planWeek("2026-11-08")).toBe("2026-11-02");
    expect(planWeek("2026-11-09")).toBe("2026-11-09");
    expect(planWeek("2025-01-01")).toBe("2024-12-30");
    expect(planWeek("2027-01-01")).toBe("2026-12-28");
  });
});

describe(planEligible, () => {
  it("планировать можно только открытую задачу", () => {
    expect(planEligible(task("t", "p"))).toBe(true);
    expect(planEligible({ ...task("t", "p"), status: "doing" })).toBe(true);
    expect(planEligible({ ...task("t", "p"), status: "done" })).toBe(false);
    expect(planEligible({ ...task("t", "p"), status: "killed" })).toBe(false);
  });
});

// ─── Моки ──────────────────────────────────────────────────────────────────────

function recorder(): {
  updates: { id: string; patch: { plannedFor: Day } }[];
  plans: { week: Day; taskIds: readonly string[] }[];
  updateTask: (id: string, patch: { plannedFor: Day }) => Promise<void>;
  confirmWeekPlan: (week: Day, taskIds: readonly string[]) => Promise<unknown>;
} {
  const updates: { id: string; patch: { plannedFor: Day } }[] = [];
  const plans: { week: Day; taskIds: readonly string[] }[] = [];
  return {
    updates,
    plans,
    updateTask(id, patch) {
      updates.push({ id, patch });
      return Promise.resolve();
    },
    confirmWeekPlan(week, taskIds) {
      plans.push({ week, taskIds });
      return Promise.resolve();
    },
  };
}

function task(id: string, projectId: string): Task {
  return {
    id,
    projectId,
    sprintId: null,
    title: id,
    status: "backlog",
    plannedFor: null,
    remindOn: null,
    remindTime: null,
    eventOn: null,
    eventTime: null,
    calendarEventId: null,
    recurrenceId: null,
    occurrenceOn: null,
    createdAt: "2026-07-25T00:00:00.000Z",
    doneAt: null,
    source: "web",
  };
}
