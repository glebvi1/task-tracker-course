import { describe, expect, it } from "vitest";

import type { ProjectContext } from "#src/domain/model.ts";

import { contextSummary } from "./ProjectContext.tsx";
import { ago, words } from "./material.ts";

// Блок контекста меряет сам себя словами и давностью — эти цифры человек читает чаще, чем
// сами материалы. Проверяются именно подписи: склонение по числу (три формы русского счёта)
// и границы шкалы давности, где «час назад» превращается во «вчера».

describe(contextSummary, () => {
  it("считает файлы и таблицы по отдельности, а объём — общий", () => {
    const summary = contextSummary([
      item({ chars: 20_000 }),
      item({ chars: 12_000 }),
      item({ chars: 6_400, kind: "sheet" }),
    ]);
    expect(plain(summary)).toBe("2 файла · 1 таблица · ~6 400 слов");
  });

  it("не печатает тип, которого нет", () => {
    expect(plain(contextSummary([item({ chars: 600 })]))).toBe(
      "1 файл · ~100 слов",
    );
    expect(plain(contextSummary([item({ chars: 600, kind: "sheet" })]))).toBe(
      "1 таблица · ~100 слов",
    );
  });

  it("пустой контекст не притворяется нулями", () => {
    expect(contextSummary([])).toBe("пусто");
  });

  it("склоняет по последней цифре, но не в подростковом десятке", () => {
    // 11 оканчивается на единицу, но это «файлов», а не «файл».
    expect(plain(contextSummary(many(11)))).toBe("11 файлов · ~11 000 слов");
    expect(plain(contextSummary(many(2)))).toBe("2 файла · ~2 000 слов");
    expect(plain(contextSummary(many(1)))).toBe("1 файл · ~1 000 слов");
  });
});

describe(words, () => {
  it("считает слово за шесть знаков — русский текст вместе с пробелами", () => {
    expect(words(6_000)).toBe(1_000);
    expect(words(0)).toBe(0);
  });
});

describe(ago, () => {
  const now = new Date("2026-07-26T12:00:00.000Z");

  it("шкала давности идёт от минут к дням", () => {
    expect(ago("2026-07-26T11:59:30.000Z", now)).toBe("только что");
    expect(ago("2026-07-26T11:58:00.000Z", now)).toBe("2 минуты назад");
    expect(ago("2026-07-26T09:00:00.000Z", now)).toBe("3 часа назад");
    expect(ago("2026-07-25T09:00:00.000Z", now)).toBe("вчера");
    expect(ago("2026-07-23T09:00:00.000Z", now)).toBe("3 дня назад");
  });

  it("сутки без минуты — ещё часы, а не вчера", () => {
    expect(ago("2026-07-25T12:01:00.000Z", now)).toBe("23 часа назад");
  });
});

// ─── Материалы для проверок ────────────────────────────────────────────────────

/** Разряды печатаются неразрывным пробелом — в ожиданиях он неотличим от обычного. */
function plain(s: string): string {
  return s.replaceAll(" ", " ");
}

function item(patch: Partial<ProjectContext>): ProjectContext {
  return {
    id: "c1",
    projectId: "p1",
    kind: "file",
    name: "заметка.md",
    sourceUrl: "",
    chars: 0,
    enabled: true,
    syncedAt: null,
    createdAt: "2026-07-26T10:00:00.000Z",
    ...patch,
  };
}

function many(n: number): ProjectContext[] {
  return Array.from({ length: n }, () => item({ chars: 6_000 }));
}
