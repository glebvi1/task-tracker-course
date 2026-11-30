import { describe, expect, it } from "vitest";

import {
  onlyForTesting,
  parseAmount,
  parseMoneySheet,
  parseMonth,
} from "./finance.ts";

const { summaryOf } = onlyForTesting;

// Образец снят с настоящего листа «Деньги»: три месяца подряд, суммы с валютой (так в таблице
// за 2026 год) и без неё (так за 2025), обрезанные хвосты строк и месяц без единой записи.
const SHEET: readonly (readonly string[])[] = [
  ["Январь", "", "", "", "", "Февраль", "", "", "", "", "Март", "", "", ""],
  [
    "Расходы",
    "",
    "Доходы",
    "",
    "",
    "Расходы",
    "",
    "Доходы",
    "",
    "",
    "Расходы",
    "",
    "Доходы",
    "",
  ],
  [
    "Сумма",
    "Категория",
    "Сумма",
    "Категория",
    "",
    "Сумма",
    "Категория",
    "Сумма",
    "Категория",
    "",
    "Сумма",
    "Категория",
    "Сумма",
    "Категория",
  ],
  [
    "р.54",
    "Еда",
    "р.150 000",
    "ЗП, Паша",
    "",
    "178",
    "Еда",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
  ],
  ["р.1 163", "Кафе", "", "", "", "р.1 272", "Еда"],
  ["", "", "", "", "", "р.120", ""],
];

describe(parseMoneySheet, () => {
  it("собирает расходы и доходы всех месяцев блока", () => {
    expect(parseMoneySheet(SHEET, 2026)).toStrictEqual([
      { year: 2026, month: 1, kind: "expense", amount: 54, category: "Еда" },
      {
        year: 2026,
        month: 1,
        kind: "expense",
        amount: 1163,
        category: "Кафе",
      },
      {
        year: 2026,
        month: 1,
        kind: "income",
        amount: 150_000,
        category: "ЗП, Паша",
      },
      { year: 2026, month: 2, kind: "expense", amount: 178, category: "Еда" },
      { year: 2026, month: 2, kind: "expense", amount: 1272, category: "Еда" },
      { year: 2026, month: 2, kind: "expense", amount: 120, category: "" },
    ]);
  });

  it("год берёт снаружи — в самом листе его нет", () => {
    const parsed = parseMoneySheet(SHEET, 2025);
    expect(parsed.every((t) => t.year === 2025)).toBe(true);
  });

  it("месяц без записей не даёт ни одной транзакции", () => {
    const march = parseMoneySheet(SHEET, 2026).filter((t) => t.month === 3);
    expect(march).toStrictEqual([]);
  });

  it("переживает сдвиг блоков — раскладку задают подписи, а не счёт колонок", () => {
    const shifted = SHEET.map(function insert(row) {
      return ["", ...row];
    });
    expect(parseMoneySheet(shifted, 2026)).toStrictEqual(
      parseMoneySheet(SHEET, 2026),
    );
  });

  it("на пустом и обрезанном листе не падает", () => {
    expect(parseMoneySheet([], 2026)).toStrictEqual([]);
    expect(parseMoneySheet([["Январь"]], 2026)).toStrictEqual([]);
    expect(
      parseMoneySheet([["Январь"], ["Расходы"], ["Сумма"]], 2026),
    ).toStrictEqual([]);
  });
});

describe(parseAmount, () => {
  it("снимает валюту и разделители тысяч", () => {
    expect(parseAmount("р.150 000")).toBe(150_000);
    expect(parseAmount("р.54")).toBe(54);
    expect(parseAmount("р.1 163")).toBe(1163);
    expect(parseAmount("150 000 ₽")).toBe(150_000);
  });

  it("понимает неразрывный пробел — таблица отдаёт форматированный текст", () => {
    expect(parseAmount("р.150\u00A0000")).toBe(150_000);
    expect(parseAmount("1\u202F234")).toBe(1234);
  });

  it("читает голое число — так записан 2025 год", () => {
    expect(parseAmount("256")).toBe(256);
    expect(parseAmount(" 2990 ")).toBe(2990);
  });

  it("понимает копейки через запятую", () => {
    expect(parseAmount("р.1 234,56")).toBe(1234.56);
    expect(parseAmount("12.50")).toBe(12.5);
  });

  it("пустая ячейка и текст суммой не считаются", () => {
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("-")).toBeNull();
    expect(parseAmount("Еда")).toBeNull();
    expect(parseAmount("Категория")).toBeNull();
  });
});

describe(parseMonth, () => {
  it("читает подпись блока", () => {
    expect(parseMonth("Январь")).toBe(1);
    expect(parseMonth("Июнь")).toBe(6);
    expect(parseMonth("Декабрь")).toBe(12);
  });

  it("не зависит от регистра и падежа", () => {
    expect(parseMonth("  МАРТ ")).toBe(3);
    expect(parseMonth("марта")).toBe(3);
  });

  it("на пустую ячейку и на всё остальное отвечает «не месяц»", () => {
    expect(parseMonth("")).toBeNull();
    expect(parseMonth("Сумма")).toBeNull();
    expect(parseMonth("Итог месяц")).toBeNull();
  });
});

describe("сводка для ментора", () => {
  const ALL = parseMoneySheet(SHEET, 2026);

  it("считает доходы, расходы и крупнейшие статьи", () => {
    expect(summaryOf(ALL, 2026, 1)).toBe(
      "доходы 150 000 ₽, расходы 1 217 ₽; крупнейшие статьи: Кафе 1 163, Еда 54",
    );
  });

  it("месяц без доходов показывает нулём, а не пропуском", () => {
    expect(summaryOf(ALL, 2026, 2)).toBe(
      "доходы 0 ₽, расходы 1 570 ₽; крупнейшие статьи: Еда 1 450, без категории 120",
    );
  });

  it("честно говорит, когда данных за месяц нет", () => {
    expect(summaryOf(ALL, 2026, 3)).toBe("данных за этот месяц в таблице нет");
    expect(summaryOf(ALL, 2019, 1)).toBe("данных за этот месяц в таблице нет");
  });
});
