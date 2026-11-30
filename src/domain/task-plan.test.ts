import { describe, expect, it } from "vitest";

import { taskPlan } from "./task-plan.ts";

describe(taskPlan, () => {
  it.each([
    ["2026-11-04", "2026-11-02"],
    ["2026-11-08", "2026-11-02"],
    ["2026-11-09", "2026-11-09"],
    ["2027-01-01", "2026-12-28"],
    ["2027-01-04", "2027-01-04"],
  ])("дата %s определяет неделю %s", (plannedFor, plannedWeek) => {
    expect(taskPlan({}, { plannedFor })).toStrictEqual({
      ok: true,
      plannedWeek,
    });
  });

  it("перенос даты меняет неделю; снятие даты сохраняет её", () => {
    const existing = { plannedFor: "2026-11-04", plannedWeek: "2026-11-02" };
    expect(taskPlan(existing, { plannedFor: "2026-11-10" })).toStrictEqual({
      ok: true,
      plannedWeek: "2026-11-09",
    });
    expect(taskPlan(existing, { plannedFor: null })).toStrictEqual({
      ok: true,
      plannedWeek: "2026-11-02",
    });
    expect(
      taskPlan({ plannedWeek: "2026-11-02" }, { plannedWeek: null }),
    ).toStrictEqual({ ok: true, plannedWeek: null });
  });

  it("назначение недели без дня не придумывает дату", () => {
    expect(taskPlan({}, { plannedWeek: "2026-11-02" })).toStrictEqual({
      ok: true,
      plannedWeek: "2026-11-02",
    });
  });

  it("смена недели датированной задачи требует явного дня или снятия даты", () => {
    const existing = { plannedFor: "2026-11-04", plannedWeek: "2026-11-02" };
    expect(taskPlan(existing, { plannedWeek: "2026-11-09" }).ok).toBe(false);
    expect(taskPlan(existing, { plannedWeek: null }).ok).toBe(false);
    expect(
      taskPlan(existing, { plannedWeek: "2026-11-09", plannedFor: null }),
    ).toStrictEqual({ ok: true, plannedWeek: "2026-11-09" });
    expect(
      taskPlan(existing, {
        plannedWeek: "2026-11-09",
        plannedFor: "2026-11-10",
      }),
    ).toStrictEqual({ ok: true, plannedWeek: "2026-11-09" });
  });

  it("независимое событие сохраняет дату, план имеет приоритет", () => {
    expect(taskPlan({}, { eventOn: "2026-11-10" })).toStrictEqual({
      ok: true,
      plannedWeek: "2026-11-09",
    });
    expect(
      taskPlan({}, { plannedFor: "2026-11-04", eventOn: "2026-11-10" }),
    ).toStrictEqual({ ok: true, plannedWeek: "2026-11-02" });
  });

  it("изменение статуса не меняет план датированной задачи и задач без срока", () => {
    expect(
      taskPlan({ plannedFor: "2026-11-04", plannedWeek: "2026-11-02" }, {}),
    ).toStrictEqual({ ok: true, plannedWeek: "2026-11-02" });
    expect(taskPlan({ plannedWeek: "2026-11-02" }, {})).toStrictEqual({
      ok: true,
      plannedWeek: "2026-11-02",
    });
    expect(taskPlan({}, {})).toStrictEqual({ ok: true, plannedWeek: null });
  });

  it.each([
    { plannedFor: "2026-02-30" },
    { plannedWeek: "2026-11-04" },
    { plannedWeek: "oops" },
  ])("отклоняет некорректные дни и не понедельник", (patch) => {
    expect(taskPlan({}, patch).ok).toBe(false);
  });
});
