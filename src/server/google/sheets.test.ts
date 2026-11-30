import { describe, expect, it } from "vitest";

import { a1Range } from "./sheets.ts";

describe(a1Range, () => {
  it("берёт имя листа в кавычки — иначе пробел и двоеточие ломают разбор диапазона", () => {
    expect(a1Range("Темка: Репетство", "A1:C9")).toBe(
      "'Темка: Репетство'!A1:C9",
    );
    expect(a1Range("Деньги", "A1:CZ1000")).toBe("'Деньги'!A1:CZ1000");
  });

  it("удваивает апостроф внутри имени — так его экранирует сама A1-нотация", () => {
    expect(a1Range("Гошин'с", "A1:B2")).toBe("'Гошин''с'!A1:B2");
  });
});
