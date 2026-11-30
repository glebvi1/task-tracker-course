import { describe, expect, it } from "vitest";

import { DEFAULT_TEXT, knownKey, PROMPT_KEYS, promptPart } from "./text.ts";

// Ключи промптов — первичный ключ в базе и часть адреса запроса, поэтому проверяются, а не
// подразумеваются. Умолчания — единственный источник исходного текста: «вернуть исходный»
// удаляет правку, а не восстанавливает текст по памяти.

describe(knownKey, () => {
  it("узнаёт все объявленные ключи", () => {
    for (const key of PROMPT_KEYS) {
      expect(knownKey(key)).toBe(true);
    }
  });

  it("не пропускает чужой ключ", () => {
    // Ключ приходит из адреса: без проверки правка завела бы строку, которую никто не читает.
    expect(knownKey("report.daily")).toBe(false);
    expect(knownKey("")).toBe(false);
    expect(knownKey("__proto__")).toBe(false);
  });
});

describe("умолчания", () => {
  it("есть у каждого ключа и не пустые", () => {
    for (const key of PROMPT_KEYS) {
      expect(DEFAULT_TEXT[key].trim().length).toBeGreaterThan(100);
    }
  });

  it("у каждого ключа есть имя и пояснение для окна настроек", () => {
    for (const key of PROMPT_KEYS) {
      const part = promptPart(key);
      expect(part.name).not.toBe("");
      expect(part.about).not.toBe("");
    }
  });

  it("правила разбора речи перечисляют все намерения", () => {
    // Промпт и размеченное объединение в домене обязаны совпадать: намерение, которого нет
    // в промпте, модель не вернёт никогда, а лишнее в промпте отсеется валидацией — и в обоих
    // случаях человек не поймёт, почему сказанное не сработало.
    const rules = DEFAULT_TEXT["capture.rules"];
    for (const kind of [
      "create-task",
      "complete-task",
      "kill-task",
      "log-task",
      "plan-task",
      "remind-task",
      "event-task",
      "create-sprint",
      "sprint-task",
      "journal",
    ]) {
      expect(rules, `${kind} не описан в промпте`).toContain(kind);
    }
  });

  it("правила письма и задачи жанров различаются между собой", () => {
    const texts = PROMPT_KEYS.map((key) => DEFAULT_TEXT[key]);
    expect(new Set(texts).size).toBe(PROMPT_KEYS.length);
  });

  // Трекер личный, читатель у него один. Модель, не знающая его имени, вынужденно говорит
  // «человек» — и разбор перестаёт звучать как разговор с ним.
  it("каждое умолчание зовёт владельца по имени", () => {
    for (const key of PROMPT_KEYS) {
      expect(DEFAULT_TEXT[key], `${key} не зовёт по имени`).toContain("Глеб");
    }
  });

  it("в правилах разбора речи безличного «человека» не осталось", () => {
    expect(DEFAULT_TEXT["capture.rules"]).not.toMatch(/человек/i);
    expect(DEFAULT_TEXT["capture.rules"]).not.toMatch(/владельц/i);
  });

  it("правила отчёта прямо требуют обращения на «ты» по имени", () => {
    const rules = DEFAULT_TEXT["report.rules"];
    expect(rules).toContain("на «ты»");
    expect(rules).toContain("Безличных формулировок");
  });
});
