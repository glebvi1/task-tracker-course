import { describe, expect, it } from "vitest";

import type { ReportFacts } from "#src/domain/model.ts";

import type { Material } from "./context.ts";
import {
  eveningPrompt,
  type MentorContext,
  monthlyPrompt,
  morningPrompt,
  weeklyPrompt,
} from "./prompt.ts";
import { DEFAULT_TEXT } from "./text.ts";

describe(morningPrompt, () => {
  it("кладёт плашку роли в system, а данные — в файлы", () => {
    const prompt = morningPrompt(
      context({ persona: "Ты — сэр Джуффин Халли." }),
    );
    expect(prompt.system).toContain("Ты — сэр Джуффин Халли.");
    expect(prompt.task).not.toContain("Джуффин");
  });

  it("просит короткое наставление, а не разбор", () => {
    expect(morningPrompt(context()).task).toContain("Наставление на день");
  });

  it("перечисляет взятое на сегодня, события и именинников — в файле дня", () => {
    const prompt = morningPrompt(
      context({
        facts: facts({
          planned: 2,
          openTitles: ["Написать Ване · Нетворкинг", "Дописать отчёт"],
          events: ["14:00 — Созвон"],
          birthdays: ["Иван Петров (@vanya)"],
        }),
      }),
    );
    const today = body(prompt.materials, "data/today.md");
    expect(today).toContain("Написать Ване · Нетворкинг");
    expect(today).toContain("14:00 — Созвон");
    expect(today).toContain("Иван Петров (@vanya)");
  });

  it("подсвечивает пустой план отдельной строкой", () => {
    const prompt = morningPrompt(
      context({ facts: facts({ emptyPlan: true }) }),
    );
    expect(body(prompt.materials, "data/today.md")).toContain(
      "НЕ ВЫБРАНО НИ ОДНОЙ ЗАДАЧИ",
    );
  });

  it("не печатает заголовков пустых разделов", () => {
    const prompt = morningPrompt(
      context({ facts: facts({ openTitles: ["Дописать отчёт"] }) }),
    );
    const today = body(prompt.materials, "data/today.md");
    expect(today).toContain("ЧТО ВЗЯТО НА СЕГОДНЯ");
    expect(today).not.toContain("НАПОМИНАНИЯ");
    expect(today).not.toContain("СОБЫТИЯ");
  });

  it("даёт вчерашний контекст: логи задач и запись о дне", () => {
    const prompt = morningPrompt(
      context({
        logs: [
          {
            day: "2026-07-24",
            title: "Дописать отчёт",
            text: "застрял на выводах",
          },
        ],
        journal: ["день ушёл на созвоны"],
      }),
    );
    expect(body(prompt.materials, "data/logs.md")).toContain(
      "Дописать отчёт: застрял на выводах",
    );
    expect(body(prompt.materials, "data/journal.md")).toContain(
      "день ушёл на созвоны",
    );
  });
});

describe(eveningPrompt, () => {
  it("просит разбор дня, счёт кладёт в задание, списки — в файл", () => {
    const prompt = eveningPrompt(
      context({
        facts: facts({
          planned: 3,
          done: 1,
          killed: 1,
          carried: 1,
          doneTitles: ["Написать Ване"],
          openTitles: ["Дописать отчёт"],
          killedTitles: ["Разобрать почту"],
        }),
      }),
    );
    expect(prompt.task).toContain("Разбор дня");
    // Счёт остаётся в задании: без него агент не видит масштаба дня и не понимает,
    // стоит ли вообще открывать логи.
    expect(prompt.task).toContain("взято 3, сделано 1, не закрыто 1, убито 1");

    const day = body(prompt.materials, "data/day.md");
    expect(day).toContain("СДЕЛАНО");
    expect(day).toContain("Дописать отчёт");
    expect(day).toContain("Разобрать почту");
  });
});

describe(weeklyPrompt, () => {
  it("подписывает неделю и требует одну рекомендацию", () => {
    const prompt = weeklyPrompt(context({ day: "2026-07-20" }));
    expect(prompt.task).toContain("20 июля — 26 июля");
    expect(prompt.task).toContain("ОДНОЙ конкретной рекомендацией");
  });
});

describe("карта материалов", () => {
  it("перечисляет пути файлов, а не их содержимое", () => {
    const prompt = eveningPrompt(
      context({
        facts: facts({ done: 1, doneTitles: ["Написать Ване"] }),
        journal: ["вымотался, но лендинг закрыл"],
      }),
    );
    expect(prompt.task).toContain("`data/day.md`");
    expect(prompt.task).toContain("`data/journal.md`");
    // Ради этого всё и затевалось: данные лежат файлами, а не в теле задания.
    expect(prompt.task).not.toContain("вымотался, но лендинг закрыл");
    expect(prompt.task).not.toContain("Написать Ване");
  });

  it("пустой файл в карту не попадает — открывать его было бы незачем", () => {
    const prompt = morningPrompt(context());
    expect(paths(prompt.materials)).not.toContain("data/logs.md");
    expect(prompt.task).not.toContain("data/logs.md");
  });

  it("день без единого материала честно сообщает об этом", () => {
    expect(morningPrompt(context()).task).toContain("МАТЕРИАЛОВ НЕТ");
  });

  it("справочные материалы едут следом за данными и в том же виде", () => {
    const brief: Material = {
      path: "context/projects/1-гироскоп.md",
      text: "всё про продукт",
      about: "Гироскоп — продукт про внимание",
    };
    const prompt = morningPrompt(context({ context: [brief] }));
    expect(paths(prompt.materials)).toContain(brief.path);
    expect(prompt.task).toContain("Гироскоп — продукт про внимание");
    expect(prompt.task).not.toContain("всё про продукт");
  });
});

describe("постоянная часть промпта", () => {
  it("одинакова во всех четырёх наборах — различается только задача", () => {
    const one = context({ persona: "Ты — старший брат." });
    const systems = [
      morningPrompt(one).system,
      eveningPrompt(one).system,
      weeklyPrompt(one).system,
      monthlyPrompt(one).system,
    ];
    for (const text of systems) {
      expect(text).toContain("Ты — старший брат.");
      expect(text).toContain("Запрещённые обороты");
      expect(text).toContain("Не пересказывай цифры");
    }
    // Роль и правила общие, поэтому system у всех четырёх совпадает дословно: жанр задаёт
    // задание, а не системный промпт.
    expect(new Set(systems).size).toBe(1);
  });

  it("каждый набор просит свой жанр", () => {
    const one = context();
    const tasks = new Set([
      morningPrompt(one).task,
      eveningPrompt(one).task,
      weeklyPrompt(one).task,
      monthlyPrompt(one).task,
    ]);
    expect(tasks.size, "each kind must ask for its own genre").toBe(4);
  });

  it("правила объясняют агенту, что делать с файлами контекста", () => {
    const { system } = morningPrompt(context());
    expect(system).toContain("context/me/");
    expect(system).toContain("context/projects/");
  });
});

// ─── Помощники ─────────────────────────────────────────────────────────────────

function paths(materials: readonly Material[]): string[] {
  return materials.map((item) => item.path);
}

function body(materials: readonly Material[], path: string): string {
  const found = materials.find((item) => item.path === path);
  expect(found, `материал ${path} не собран`).toBeDefined();
  return found?.text ?? "";
}

function context(patch: Partial<MentorContext> = {}): MentorContext {
  return {
    persona: "Ты — старший брат.",
    texts: DEFAULT_TEXT,
    day: "2026-07-25",
    facts: facts(),
    logs: [],
    journal: [],
    context: [],
    ...patch,
  };
}

function facts(patch: Partial<ReportFacts> = {}): ReportFacts {
  return {
    planned: 0,
    done: 0,
    killed: 0,
    carried: 0,
    doneTitles: [],
    openTitles: [],
    killedTitles: [],
    events: [],
    reminders: [],
    birthdays: [],
    emptyPlan: false,
    ...patch,
  };
}
