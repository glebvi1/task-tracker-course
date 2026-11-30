import { describe, expect, it } from "vitest";

import type { Capture, Draft } from "#src/domain/model.ts";

import { captureUser, onlyForTesting } from "./capture.ts";
import type { Catalog } from "./catalog.ts";

const { fallbackDraft, plausible } = onlyForTesting;

describe(fallbackDraft, () => {
  it("сохраняет короткий исходный текст одной задачей в «Разное»", () => {
    const draft = fallbackDraft("купить щётку и позвонить врачу", null);

    expect(draft.intents).toStrictEqual([
      { kind: "create-task", title: "купить щётку и позвонить врачу" },
    ]);
    expect(draft.note).toContain("ИИ сейчас недоступен");
    expect(draft.note).toContain("«Разное»");
  });

  it("не теряет длинный текст и правку прошлой карточки", () => {
    const previous: Capture = {
      id: "c1",
      at: "2026-07-25T18:00:00.000Z",
      transcript: "исходная диктовка",
      draft: { intents: [], note: "" },
      status: "pending",
      chatMessageId: null,
    };
    const correction = "уточнение ".repeat(60).trim();
    const draft = fallbackDraft(correction, previous);
    const intent = draft.intents.at(0);

    expect(intent?.kind).toBe("create-task");
    expect(intent?.kind === "create-task" && intent.title).toHaveLength(400);
    expect(intent?.kind === "create-task" && intent.log).toContain(
      "исходная диктовка\n\nПравка:",
    );
    expect(intent?.kind === "create-task" && intent.log).toContain(correction);
  });
});

describe(plausible, () => {
  it("выбрасывает намерение по несуществующей задаче и пишет об этом в note", () => {
    const draft = plausible(
      {
        intents: [
          { kind: "complete-task", taskId: "ghost" },
          { kind: "journal", text: "день прошёл ровно" },
        ],
        note: "",
      },
      state(),
    );
    expect(draft.intents).toStrictEqual([
      { kind: "journal", text: "день прошёл ровно" },
    ]);
    expect(draft.note).toContain("ghost");
  });

  it("оставляет намерения по задачам из каталога", () => {
    const intents: Draft["intents"] = [
      { kind: "complete-task", taskId: "t1", log: "закрыл за час" },
      { kind: "plan-task", taskId: "t2", day: "2026-07-26" },
    ];
    const draft = plausible({ intents, note: "всё понятно" }, state());
    expect(draft.intents).toStrictEqual(intents);
    expect(draft.note).toBe("всё понятно");
  });

  it("снимает выдуманный проект, но саму задачу сохраняет", () => {
    const draft = plausible(
      {
        intents: [
          { kind: "create-task", title: "Написать Ване", projectId: "nope" },
        ],
        note: "",
      },
      state(),
    );
    expect(draft.intents).toStrictEqual([
      { kind: "create-task", title: "Написать Ване" },
    ]);
  });

  it("не трогает проект, который есть в каталоге", () => {
    const intents: Draft["intents"] = [
      { kind: "create-task", title: "Написать Ване", projectId: "p1" },
    ];
    const draft = plausible({ intents, note: "" }, state());
    expect(draft.intents).toStrictEqual(intents);
  });

  it("снимает выдуманный спринт, но задачу в спринт всё равно кладёт", () => {
    const draft = plausible(
      {
        intents: [{ kind: "sprint-task", taskId: "t1", sprintId: "nope" }],
        note: "",
      },
      state(),
    );
    // Без спринта исполнение возьмёт идущий спринт проекта задачи — это и имелось в виду.
    expect(draft.intents).toStrictEqual([
      { kind: "sprint-task", taskId: "t1" },
    ]);
  });

  it("оставляет спринт из каталога как есть", () => {
    const intents: Draft["intents"] = [
      { kind: "sprint-task", taskId: "t1", sprintId: "s1" },
    ];
    const draft = plausible({ intents, note: "" }, state());
    expect(draft.intents).toStrictEqual(intents);
  });

  it("выбрасывает спринт с перевёрнутым отрезком", () => {
    const draft = plausible(
      {
        intents: [
          {
            kind: "create-sprint",
            projectId: "p1",
            startsOn: "2026-08-02",
            endsOn: "2026-07-27",
          },
        ],
        note: "",
      },
      state(),
    );
    // Такой спринт не нашёл бы ни один запрос по датам: он остался бы в базе, но выпал из
    // каталога, из «текущего» и из плана недели.
    expect(draft.intents).toStrictEqual([]);
    expect(draft.note).toContain("раньше начала");
  });

  it("оставляет спринт длиной в один день", () => {
    const intents: Draft["intents"] = [
      {
        kind: "create-sprint",
        projectId: "p1",
        startsOn: "2026-07-27",
        endsOn: "2026-07-27",
      },
    ];
    const draft = plausible({ intents, note: "" }, state());
    expect(draft.intents).toStrictEqual(intents);
  });

  it("выбрасывает спринт по несуществующей задаче целиком", () => {
    const draft = plausible(
      {
        intents: [{ kind: "sprint-task", taskId: "ghost", sprintId: "s1" }],
        note: "",
      },
      state(),
    );
    expect(draft.intents).toStrictEqual([]);
    expect(draft.note).toContain("ghost");
  });
});

describe(captureUser, () => {
  it("даёт модели готовый календарь, состояние трекера и расшифровку", () => {
    const user = captureUser(
      "надо написать Ване",
      "2026-07-25",
      state(),
      null,
      "",
    );
    // Дни недели модель не считает — берёт из календаря, поэтому он и в промпте, и в тесте.
    expect(user).toContain("2026-07-25 — суббота, 25 июля ← сегодня");
    expect(user).toContain("2026-07-26 — воскресенье, 26 июля ← завтра");
    expect(user).toContain("2026-07-29 — среда, 29 июля");
    expect(user).toContain("t1 · Написать Ване");
    expect(user).toContain("надо написать Ване");
  });

  it("в режиме правки показывает прошлый черновик и саму правку", () => {
    const previous: Capture = {
      id: "c1",
      at: "2026-07-25T18:00:00.000Z",
      transcript: "написать Ване и купить щётку",
      draft: { intents: [{ kind: "journal", text: "устал" }], note: "" },
      status: "pending",
      chatMessageId: null,
    };
    const user = captureUser(
      "щётку не надо",
      "2026-07-25",
      state(),
      previous,
      "",
    );
    expect(user).toContain("ЦЕЛИКОМ");
    expect(user).toContain("написать Ване и купить щётку");
    expect(user).toContain('"kind":"journal"');
    expect(user).toContain("щётку не надо");
  });

  it("контекст про Глеба идёт первым блоком — он объясняет остальные", () => {
    const user = captureUser(
      "надо написать Ване",
      "2026-07-25",
      state(),
      null,
      "ПРО ГЛЕБА\nПро меня\nБГ и Гироскоп — один и тот же проект.",
    );
    expect(user.startsWith("ПРО ГЛЕБА")).toBe(true);
    expect(user).toContain("БГ и Гироскоп");
  });

  it("без контекста про Глеба пустого раздела в промпте нет", () => {
    const user = captureUser(
      "надо написать Ване",
      "2026-07-25",
      state(),
      null,
      "",
    );
    expect(user).not.toContain("ПРО ГЛЕБА");
    expect(user.startsWith("КАЛЕНДАРЬ")).toBe(true);
  });
});

// ─── Помощники ─────────────────────────────────────────────────────────────────

function state(): Catalog {
  return {
    text: "ПРОЕКТЫ (id · имя)\np1 · Нетворкинг\n\nОТКРЫТЫЕ ЗАДАЧИ\nt1 · Написать Ване · Нетворкинг · бэклог",
    taskIds: new Set(["t1", "t2"]),
    projectIds: new Set(["p1"]),
    sprintIds: new Set(["s1"]),
  };
}
