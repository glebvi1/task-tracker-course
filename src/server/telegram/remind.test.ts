import { describe, expect, it } from "vitest";

import type { Task } from "#src/domain/model.ts";

import { remindCallback, remindKeyboard, renderRemindPing } from "./remind.ts";

// Разбор нажатия и разметка пинка — чистые функции, поэтому проверяются без БД и сети.
// Применение ответа (`applyRemindAnswer`) ходит в хранилище и покрыто прогоном на живой базе.

describe(renderRemindPing, () => {
  it("показывает дело, время и проект", () => {
    const text = renderRemindPing(
      { ...task(), remindTime: "14:30" },
      "Нетворкинг",
    );

    expect(text).toContain("Напоминание");
    expect(text).toContain("Позвонить Никите");
    expect(text).toContain("14:30 · Нетворкинг");
  });

  it("не оставляет пустую строку, когда ни времени, ни проекта нет", () => {
    expect(renderRemindPing(task(), "")).toBe(
      "⏰ <b>Напоминание</b>\nПозвонить Никите\n\nСделал?",
    );
  });

  it("экранирует название: угловая скобка из задачи не должна ломать разметку", () => {
    expect(renderRemindPing({ ...task(), title: "<b>план</b>" }, "")).toContain(
      "&lt;b&gt;план&lt;/b&gt;",
    );
  });
});

describe(remindKeyboard, () => {
  it("укладывается в лимит `callback_data` — 64 байта", () => {
    const rows = remindKeyboard("abcdef012345", "2026-07-27");

    for (const button of rows.flat()) {
      expect(Buffer.byteLength(button.data, "utf8")).toBeLessThanOrEqual(64);
    }
  });

  it("кнопки разбираются тем же модулем, что их собрал", () => {
    const [done, undone] = remindKeyboard("abcdef012345", "2026-07-27").flat();

    expect(remindCallback(done.data)).toStrictEqual({
      answer: "done",
      day: "2026-07-27",
      taskId: "abcdef012345",
    });
    expect(remindCallback(undone.data)).toStrictEqual({
      answer: "undone",
      day: "2026-07-27",
      taskId: "abcdef012345",
    });
  });
});

describe(remindCallback, () => {
  it("не перехватывает колбэки карточки разбора", () => {
    expect(remindCallback("a:abcdef012345")).toBeNull();
    expect(remindCallback("x:abcdef012345")).toBeNull();
  });

  it("отбивает мусор вместо дня и пустой ключ задачи", () => {
    expect(remindCallback("rd:вчера:abcdef012345")).toBeNull();
    expect(remindCallback("rd:26-07-27:abcdef012345")).toBeNull();
    expect(remindCallback("rd:2026-07-27:")).toBeNull();
    expect(remindCallback("rd:2026-07-27")).toBeNull();
    expect(remindCallback("")).toBeNull();
  });
});

function task(): Task {
  return {
    calendarEventId: null,
    createdAt: "2026-07-20T10:00:00.000Z",
    doneAt: null,
    eventOn: null,
    eventTime: null,
    id: "abcdef012345",
    occurrenceOn: null,
    plannedFor: null,
    projectId: "p1",
    recurrenceId: null,
    remindOn: "2026-07-27",
    remindTime: null,
    source: "web",
    sprintId: null,
    status: "backlog",
    title: "Позвонить Никите",
  };
}
