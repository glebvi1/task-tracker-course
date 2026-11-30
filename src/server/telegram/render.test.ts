import { describe, expect, it } from "vitest";

import type { Contact, Draft, Report, Task } from "#src/domain/model.ts";

import {
  type DraftContext,
  escapeHtml,
  renderApplied,
  renderDraft,
  renderNudge,
  renderReport,
  renderTodayList,
  splitMessage,
} from "./render.ts";

describe(escapeHtml, () => {
  it("экранирует ровно три символа, которые разбирает телеграм", () => {
    expect(escapeHtml(`a & b < c > d "e" 'f'`)).toBe(
      `a &amp; b &lt; c &gt; d "e" 'f'`,
    );
  });

  it("экранирует амперсанд первым, иначе сущности удваиваются", () => {
    expect(escapeHtml("<b>")).toBe("&lt;b&gt;");
    expect(escapeHtml("&lt;")).toBe("&amp;lt;");
  });
});

describe(splitMessage, () => {
  it("короткий текст не трогает", () => {
    expect(splitMessage("привет", 100)).toStrictEqual(["привет"]);
  });

  it("режет длинный текст по границе абзаца", () => {
    const text = paragraphs(12, 50);
    const chunks = splitMessage(text, 200);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(200);
    }
    expect(chunks.join("\n\n")).toBe(text);
  });

  it("режет по переводу строки, когда пустых строк нет", () => {
    const text = Array.from({ length: 12 }, () => "я".repeat(50)).join("\n");
    const chunks = splitMessage(text, 200);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join("\n")).toBe(text);
  });

  it("не разрывает суррогатную пару", () => {
    const text = "😀".repeat(200);
    const chunks = splitMessage(text, 101);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk).not.toMatch(/[\uD800-\uDBFF]$/);
      expect(chunk).not.toMatch(/^[\uDC00-\uDFFF]/);
    }
    expect(chunks.join("")).toBe(text);
  });

  it("не разрывает HTML-сущность", () => {
    const text = "&amp;".repeat(60);
    const chunks = splitMessage(text, 22);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk).not.toMatch(/&(?!amp;)/);
      expect(chunk.length % 5).toBe(0);
    }
    expect(chunks.join("")).toBe(text);
  });

  it("не разрывает тег", () => {
    const text = Array.from(
      { length: 20 },
      () => `<b>${"ж".repeat(30)}</b>`,
    ).join("");
    const chunks = splitMessage(text, 100);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(occurrences(chunk, "<")).toBe(occurrences(chunk, ">"));
    }
    expect(chunks.join("")).toBe(text);
  });

  it("не разрывает тег с атрибутом, где есть пробел", () => {
    const link = `<a href="https://example.com/a b">ссылка</a>`;
    const text = `${"с".repeat(90)} ${link} ${"т".repeat(90)}`;
    const chunks = splitMessage(text, 110);

    for (const chunk of chunks) {
      expect(occurrences(chunk, "<")).toBe(occurrences(chunk, ">"));
    }
  });
});

describe(renderDraft, () => {
  it("показывает пункты с проектом, датой и заметкой модели", () => {
    const draft: Draft = {
      intents: [
        {
          kind: "create-task",
          title: "Позвонить Никите",
          projectId: "p1",
          plannedFor: "2026-07-26",
        },
        { kind: "complete-task", taskId: "t1", log: "докрутил формы" },
        { kind: "journal", text: "день вышел рваным" },
      ],
      note: "проект для первой угадал по контексту",
    };

    const card = renderDraft(draft, context());

    expect(card).toContain("Позвонить Никите");
    expect(card).toContain("Нетворкинг");
    expect(card).toContain("завтра");
    expect(card).toContain("Сделать лендинг");
    expect(card).toContain("докрутил формы");
    expect(card).toContain("В дневник");
    expect(card).toContain("проект для первой угадал по контексту");
    expect(card).toContain("3.");
  });

  it("задачу после нового спринта обещает положить именно в него", () => {
    const draft: Draft = {
      intents: [
        {
          kind: "create-sprint",
          projectId: "p1",
          title: "Питч",
          startsOn: "2026-07-27",
          endsOn: "2026-08-02",
        },
        { kind: "sprint-task", taskId: "t1" },
      ],
      note: "",
    };

    const card = renderDraft(draft, context());

    expect(card).toContain("Новый спринт «Питч»");
    // Ровно так же прочитает черновик исполнение: без этой строки человек подтверждал бы
    // «в спринт этой недели», а задача уезжала бы в только что заведённый.
    expect(card).toContain("в новый спринт «Питч»");
    expect(card).not.toContain("в спринт этой недели");
  });

  it("без нового спринта задача уходит в спринт этой недели", () => {
    const card = renderDraft(
      { intents: [{ kind: "sprint-task", taskId: "t1" }], note: "" },
      context(),
    );
    expect(card).toContain("в спринт этой недели");
  });

  it("названный спринт показывает по имени из каталога", () => {
    const card = renderDraft(
      {
        intents: [{ kind: "sprint-task", taskId: "t1", sprintId: "s1" }],
        note: "",
      },
      context(),
    );
    expect(card).toContain("спринт 20 июля — 26 июля");
  });

  it("экранирует речь и названия, а не ломается на них", () => {
    const draft: Draft = {
      intents: [{ kind: "create-task", title: "написать <b>Ване</b> & Пете" }],
      note: "",
    };

    const card = renderDraft(draft, context());

    expect(card).toContain("написать &lt;b&gt;Ване&lt;/b&gt; &amp; Пете");
    expect(card).not.toContain("<b>Ване");
  });

  it("честно говорит, когда ничего не понял", () => {
    expect(renderDraft({ intents: [], note: "" }, context())).toContain(
      "Ничего похожего на задачу не услышал",
    );
  });
});

describe(renderReport, () => {
  it("сначала план/факт, потом разбор с подписью роли", () => {
    const text = renderReport(report());

    expect(text.indexOf("План/факт")).toBeLessThan(
      text.indexOf("Старший брат"),
    );
    expect(text).toContain(
      "в плане 4 · закрыто 2 · убито 1 · из плана осталось 1",
    );
    expect(text).toContain("• Сделать лендинг");
    expect(text).toContain("братан, лендинг ты дожал");
  });

  it("умеет отдать только разбор — цифры уже показаны списком выше", () => {
    const text = renderReport(report(), { facts: false });

    expect(text).not.toContain("План/факт");
    expect(text).toContain("братан, лендинг ты дожал");
  });

  it("подсвечивает пустой план словами того отчёта, в котором он пуст", () => {
    const empty = report();
    const evening = renderReport({
      ...empty,
      facts: { ...empty.facts, emptyPlan: true },
    });
    const morning = renderReport({
      ...empty,
      kind: "morning",
      facts: { ...empty.facts, emptyPlan: true },
    });

    expect(evening).toContain("На этот день задачи не выбирались");
    expect(morning).toContain("На сегодня задачи не выбраны");
  });
});

describe(renderTodayList, () => {
  it("показывает задачи с проектом, события со временем и именинников", () => {
    const text = renderTodayList({
      day: "2026-07-25",
      tasks: [task("t1", "Сделать лендинг"), task("t2", "Позвонить Никите")],
      events: [{ ...task("t3", "Созвон с Даней"), eventTime: "14:30" }],
      reminders: [task("t4", "Никита вернулся из Китая")],
      birthdays: [birthday("Ваня Петров", "@vanya")],
      projectNames: new Map([["p1", "Нетворкинг"]]),
    });

    expect(text).toContain("суббота, 25 июля");
    expect(text).toContain("Сделать лендинг");
    expect(text).toContain("Нетворкинг");
    expect(text).toContain("14:30 — Созвон с Даней");
    expect(text).toContain("Никита вернулся из Китая");
    expect(text).toContain("Ваня Петров");
    expect(text).toContain("@vanya");
  });

  it("кладёт напоминания в общий список дня, а не отдельным блоком", () => {
    const text = renderTodayList({
      day: "2026-07-25",
      tasks: [task("t1", "Сделать лендинг")],
      events: [],
      reminders: [
        { ...task("t4", "Позвонить Никите"), remindOn: "2026-07-25" },
      ],
      birthdays: [],
      projectNames: new Map(),
    });

    const rows = text.split("\n");
    const list = rows.indexOf("<b>Задачи</b>");
    expect(list).toBeGreaterThan(0);
    // Напоминание — первой строкой списка: у него назначенный день, а не выбор мышкой.
    expect(rows[list + 1]).toContain("⏰ Позвонить Никите");
    expect(rows[list + 2]).toContain("Сделать лендинг");
  });

  it("показывает время напоминания, когда оно назначено", () => {
    const text = renderTodayList({
      day: "2026-07-25",
      tasks: [],
      events: [],
      reminders: [
        {
          ...task("t4", "Позвонить Никите"),
          remindOn: "2026-07-25",
          remindTime: "14:30",
        },
      ],
      birthdays: [],
      projectNames: new Map(),
    });

    expect(text).toContain("⏰ 14:30 — Позвонить Никите");
  });

  it("не двоит задачу, которая и выбрана на день, и напоминание", () => {
    const both = {
      ...task("t1", "Позвонить Никите"),
      remindOn: "2026-07-25",
    };
    const text = renderTodayList({
      day: "2026-07-25",
      tasks: [both],
      events: [],
      reminders: [both],
      birthdays: [],
      projectNames: new Map(),
    });

    expect(text.split("Позвонить Никите")).toHaveLength(2);
  });

  it("не считает день пустым, когда в нём одни напоминания", () => {
    const text = renderTodayList({
      day: "2026-07-25",
      tasks: [],
      events: [],
      reminders: [
        { ...task("t4", "Позвонить Никите"), remindOn: "2026-07-25" },
      ],
      birthdays: [],
      projectNames: new Map(),
    });

    expect(text).not.toContain("день чистый лист");
    expect(text).toContain("Позвонить Никите");
  });

  it("не выдумывает список, когда день пустой", () => {
    const text = renderTodayList({
      day: "2026-07-25",
      tasks: [],
      events: [],
      reminders: [],
      birthdays: [],
      projectNames: new Map(),
    });

    expect(text).toContain("день чистый лист");
    expect(text).not.toContain("Задачи");
  });
});

describe(renderNudge, () => {
  it("пинает, когда на завтра пусто", () => {
    expect(renderNudge(0)).toContain("не выбрал ни одной задачи");
  });

  it("склоняет числительное и тегает, когда есть кого", () => {
    expect(renderNudge(1, "@gleb")).toContain("@gleb");
    expect(renderNudge(1)).toContain("1 задача");
    expect(renderNudge(2)).toContain("2 задачи");
    expect(renderNudge(5)).toContain("5 задач");
    expect(renderNudge(11)).toContain("11 задач");
  });
});

describe(renderApplied, () => {
  it("перечисляет применённое", () => {
    expect(renderApplied(["создал «Позвонить Никите»"])).toContain(
      "• создал «Позвонить Никите»",
    );
  });

  it("не врёт, когда применять было нечего", () => {
    expect(renderApplied([])).toContain("нечего");
  });
});

// ─── Фикстуры ──────────────────────────────────────────────────────────────────

function context(): DraftContext {
  return {
    today: "2026-07-25",
    projectNames: new Map([["p1", "Нетворкинг"]]),
    taskTitles: new Map([["t1", "Сделать лендинг"]]),
    sprintTitles: new Map([["s1", "спринт 20 июля — 26 июля"]]),
  };
}

function task(id: string, title: string): Task {
  return {
    id,
    projectId: "p1",
    sprintId: null,
    title,
    status: "backlog",
    plannedFor: "2026-07-25",
    remindOn: null,
    remindTime: null,
    eventOn: null,
    eventTime: null,
    calendarEventId: null,
    recurrenceId: null,
    occurrenceOn: null,
    createdAt: "2026-07-20T10:00:00.000Z",
    doneAt: null,
    source: "web",
  };
}

function birthday(name: string, telegram: string): Contact {
  return {
    id: "c1",
    key: `tg:${telegram.replace("@", "")}`,
    name,
    telegram,
    birthday: "07-25",
    note: "",
    firstSeenAt: "2026-07-25T05:00:00.000Z",
    syncedAt: "2026-07-25T05:00:00.000Z",
  };
}

function report(): Report {
  return {
    id: "r1",
    kind: "evening",
    day: "2026-07-25",
    roleName: "Старший брат",
    facts: {
      planned: 4,
      done: 2,
      killed: 1,
      carried: 1,
      doneTitles: ["Сделать лендинг", "Позвонить Никите"],
      openTitles: ["Написать текст"],
      killedTitles: ["Разобрать почту"],
      events: ["14:30 Созвон с Даней"],
      reminders: [],
      birthdays: [],
      emptyPlan: false,
    },
    mentorText: "братан, лендинг ты дожал, а вот текст третий день висит",
    createdAt: "2026-07-25T18:00:00.000Z",
  };
}

function paragraphs(blocks: number, length: number): string {
  return Array.from({ length: blocks }, () => "а".repeat(length)).join("\n\n");
}

function occurrences(text: string, symbol: string): number {
  return text.split(symbol).length - 1;
}
