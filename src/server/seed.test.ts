import { describe, expect, it } from "vitest";

import { onlyForTesting } from "./seed.ts";

const { DEFAULT_ROLES, rewordOwner } = onlyForTesting;

// Плашки ролей засеваются только в пустую таблицу, поэтому на живой базе они остаются
// прежними — с безличным «человеком». Досев их переписывает, и вот его правила.

describe(rewordOwner, () => {
  it("переписывает прежние формулировки на обращение по имени", () => {
    const was = `Ты видишь
человека насквозь и не даёшь ему спрятаться за отговорками, однако делаешь это с явным
удовольствием.`;

    expect(rewordOwner(was)).toContain(
      "Глеба насквозь и не даёшь ему спрятаться",
    );
    expect(rewordOwner(was)).not.toContain("человека насквозь");
  });

  it("не трогает плашку, в которой заменять нечего", () => {
    const own = "Ты — Гэндальф. Говоришь загадками и приходишь вовремя.";
    expect(rewordOwner(own)).toBe(own);
  });

  // Досев идёт при каждом старте: второй прогон обязан ничего не найти, иначе текст поехал бы
  // дальше при каждом перезапуске сервера.
  it("идемпотентен — повторный прогон ничего не меняет", () => {
    for (const role of DEFAULT_ROLES) {
      expect(rewordOwner(role.persona)).toBe(role.persona);
    }
  });

  it("умолчания уже написаны на новый лад — досеву в них нечего искать", () => {
    for (const role of DEFAULT_ROLES) {
      expect(role.persona).not.toMatch(/человек[ауе]?\b/i);
    }
  });
});
