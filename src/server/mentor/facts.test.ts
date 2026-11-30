import { describe, expect, it } from "vitest";

import type { Task } from "#src/domain/model.ts";

import { eveningFacts, morningFacts, weeklyFacts } from "./facts.ts";

describe(morningFacts, () => {
  it("считает планом выбранное на сегодня плюс события дня", () => {
    const facts = morningFacts({
      planned: [task({ id: "a", title: "Написать Ване" })],
      events: [
        task({ id: "b", title: "Созвон", eventOn: DAY, eventTime: "14:00" }),
      ],
      reminders: [],
      birthdays: [],
    });
    expect(facts.planned).toBe(2);
    expect(facts.openTitles).toStrictEqual(["Написать Ване", "Созвон"]);
    expect(facts.emptyPlan).toBe(false);
  });

  it("не считает задачу дважды, когда она и выбрана, и событие", () => {
    const both = task({
      id: "a",
      title: "Созвон",
      eventOn: DAY,
      eventTime: "14:00",
    });
    const facts = morningFacts({
      planned: [both],
      events: [both],
      reminders: [],
      birthdays: [],
    });
    expect(facts.planned).toBe(1);
    expect(facts.openTitles).toStrictEqual(["Созвон"]);
  });

  it("помечает пустой план, даже если на день есть события", () => {
    const facts = morningFacts({
      planned: [],
      events: [
        task({ id: "b", title: "Планёрка", eventOn: DAY, eventTime: "10:00" }),
      ],
      reminders: [],
      birthdays: [],
    });
    expect(facts.emptyPlan).toBe(true);
    expect(facts.planned).toBe(1);
  });

  it("оставляет событие без времени одним заголовком", () => {
    const facts = morningFacts({
      planned: [],
      events: [task({ id: "b", title: "День рождения у Кати", eventOn: DAY })],
      reminders: [],
      birthdays: [],
    });
    expect(facts.events).toStrictEqual(["День рождения у Кати"]);
  });

  it("держит напоминания и именинников отдельно от плана", () => {
    const facts = morningFacts({
      planned: [],
      events: [],
      reminders: [
        task({
          id: "c",
          title: "Никита вернулся из Китая",
          remindOn: DAY,
          remindTime: "09:00",
        }),
      ],
      birthdays: ["Иван Петров (@vanya)"],
    });
    expect(facts.planned).toBe(0);
    expect(facts.reminders).toStrictEqual(["09:00 — Никита вернулся из Китая"]);
    expect(facts.birthdays).toStrictEqual(["Иван Петров (@vanya)"]);
  });

  it("дописывает к заголовку проект, когда имена проектов известны", () => {
    const facts = morningFacts({
      planned: [task({ id: "a", title: "Написать Ване", projectId: "p1" })],
      events: [],
      reminders: [],
      birthdays: [],
      projects: new Map([["p1", "Нетворкинг"]]),
    });
    expect(facts.openTitles).toStrictEqual(["Написать Ване · Нетворкинг"]);
  });

  it("утром ничего не переносит", () => {
    const facts = morningFacts({
      planned: [task({ id: "a" }), task({ id: "b" })],
      events: [],
      reminders: [],
      birthdays: [],
    });
    expect(facts.carried).toBe(0);
  });
});

describe(eveningFacts, () => {
  it("закрывает день без остатка, когда сделано всё", () => {
    const first = task({ id: "a", title: "Написать Ване", status: "done" });
    const second = task({ id: "b", title: "Купить щётку", status: "done" });
    const facts = eveningFacts({
      planned: [first, second],
      events: [],
      closed: [first, second],
    });
    expect(facts.done).toBe(2);
    expect(facts.carried).toBe(0);
    expect(facts.openTitles).toStrictEqual([]);
    expect(facts.doneTitles).toStrictEqual(["Написать Ване", "Купить щётку"]);
  });

  it("считает убитую задачу отдельно от сделанных и от незакрытых", () => {
    const killed = task({
      id: "a",
      title: "Разобрать почту",
      status: "killed",
    });
    const open = task({ id: "b", title: "Дописать отчёт" });
    const facts = eveningFacts({
      planned: [killed, open],
      events: [],
      closed: [killed],
    });
    expect(facts.killed).toBe(1);
    expect(facts.killedTitles).toStrictEqual(["Разобрать почту"]);
    expect(facts.done).toBe(0);
    expect(facts.carried).toBe(1);
    expect(facts.openTitles).toStrictEqual(["Дописать отчёт"]);
  });

  it("засчитывает закрытое мимо плана", () => {
    const facts = eveningFacts({
      planned: [task({ id: "a", title: "Дописать отчёт" })],
      events: [],
      closed: [task({ id: "z", title: "Забрать посылку", status: "done" })],
    });
    expect(facts.planned).toBe(1);
    expect(facts.done).toBe(1);
    expect(facts.doneTitles).toStrictEqual(["Забрать посылку"]);
    expect(facts.carried).toBe(1);
  });

  it("помечает вечер пустого плана", () => {
    const facts = eveningFacts({ planned: [], events: [], closed: [] });
    expect(facts.emptyPlan).toBe(true);
    expect(facts.planned).toBe(0);
    expect(facts.carried).toBe(0);
  });
});

describe(weeklyFacts, () => {
  it("берёт планом задачи спринтов недели и считает незакрытые", () => {
    const done = task({ id: "a", title: "Собрать лендинг", status: "done" });
    const open = task({ id: "b", title: "Написать текст", status: "doing" });
    const facts = weeklyFacts({
      sprintTasks: [done, open],
      closed: [done],
      events: [],
    });
    expect(facts.planned).toBe(2);
    expect(facts.done).toBe(1);
    expect(facts.carried).toBe(1);
    expect(facts.openTitles).toStrictEqual(["Написать текст"]);
  });

  it("подписывает события недели днём", () => {
    const facts = weeklyFacts({
      sprintTasks: [],
      closed: [],
      events: [
        task({
          id: "c",
          title: "Созвон",
          eventOn: "2026-07-24",
          eventTime: "14:00",
        }),
      ],
    });
    expect(facts.events).toStrictEqual(["24 июля 14:00 — Созвон"]);
  });

  it("помечает неделю без спринтов пустым планом", () => {
    const facts = weeklyFacts({ sprintTasks: [], closed: [], events: [] });
    expect(facts.emptyPlan).toBe(true);
    expect(facts.carried).toBe(0);
  });
});

// ─── Помощники ─────────────────────────────────────────────────────────────────

const DAY = "2026-07-25";

function task(patch: Partial<Task> & { readonly id: string }): Task {
  return {
    projectId: "p1",
    sprintId: null,
    title: "Задача",
    status: "backlog",
    plannedFor: null,
    remindOn: null,
    remindTime: null,
    eventOn: null,
    eventTime: null,
    calendarEventId: null,
    recurrenceId: null,
    occurrenceOn: null,
    createdAt: "2026-07-25T06:00:00.000Z",
    doneAt: null,
    source: "telegram",
    ...patch,
  };
}
