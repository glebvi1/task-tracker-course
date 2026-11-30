import { describe, expect, it } from "vitest";

import { nth, occurrences, type RecurRule } from "./recur.ts";
import { addDays } from "./time.ts";

// Даты правил — единственное место в системе, где ошибка молча стоит пропущенного
// поздравления, поэтому краевые случаи календаря проверяются поимённо.

describe(occurrences, () => {
  it("ежедневное правило заполняет отрезок целиком", () => {
    expect(
      occurrences(rule({ freq: "daily" }), "2026-07-24", "2026-07-27"),
    ).toStrictEqual(["2026-07-24", "2026-07-25", "2026-07-26", "2026-07-27"]);
  });

  it("недельное держит день недели, заданный началом", () => {
    // 2026-07-01 — среда.
    expect(
      occurrences(
        rule({ freq: "weekly", startsOn: "2026-07-01" }),
        "2026-07-01",
        "2026-07-31",
      ),
    ).toStrictEqual([
      "2026-07-01",
      "2026-07-08",
      "2026-07-15",
      "2026-07-22",
      "2026-07-29",
    ]);
  });

  it("не выдаёт вхождений раньше начала правила", () => {
    expect(
      occurrences(
        rule({ freq: "daily", startsOn: "2026-07-26" }),
        "2026-07-20",
        "2026-07-27",
      ),
    ).toStrictEqual(["2026-07-26", "2026-07-27"]);
  });

  it("endsOn обрезает хвост", () => {
    expect(
      occurrences(
        rule({ freq: "daily", startsOn: "2026-07-24", endsOn: "2026-07-25" }),
        "2026-07-24",
        "2026-07-31",
      ),
    ).toStrictEqual(["2026-07-24", "2026-07-25"]);
  });

  it("окно целиком до правила или после его конца даёт пусто", () => {
    const birthday = rule({ freq: "yearly", startsOn: "2026-07-26" });
    expect(occurrences(birthday, "2026-01-01", "2026-06-30")).toStrictEqual([]);
    expect(
      occurrences(
        rule({ freq: "daily", startsOn: "2026-01-01", endsOn: "2026-01-10" }),
        "2026-02-01",
        "2026-02-28",
      ),
    ).toStrictEqual([]);
  });

  it("перевёрнутый отрезок даёт пусто, а не бесконечный цикл", () => {
    expect(
      occurrences(rule({ freq: "daily" }), "2026-07-27", "2026-07-24"),
    ).toStrictEqual([]);
  });

  it("годовое правило от давнего дня рождения попадает в нужный год", () => {
    // Перебор не идёт от 1990-го: оценка снизу выводит сразу к окну.
    expect(
      occurrences(
        rule({ freq: "yearly", startsOn: "1990-05-13" }),
        "2026-01-01",
        "2026-12-31",
      ),
    ).toStrictEqual(["2026-05-13"]);
  });
});

describe("горизонт материализации", () => {
  // Горизонты живут в `schedule/recurrence.ts`, но проверять их надо здесь: смысл у них
  // календарный, и ломается он именно на арифметике вхождений.
  const YEARLY_HORIZON_DAYS = 364;

  it("ежегодное правило даёт РОВНО одно вхождение в своём горизонте", () => {
    // 365 и больше завели бы сразу два — в этом году и в следующем, — и в проекте появились
    // бы поздравления с датой более чем через год. Ровно этим и был найден потолок.
    const today = "2026-07-26";
    const birthday = rule({ freq: "yearly", startsOn: today });
    const horizon = addDays(today, YEARLY_HORIZON_DAYS);
    expect(occurrences(birthday, today, horizon)).toStrictEqual([today]);
  });

  it("день рождения через полгода в горизонт попадает", () => {
    const today = "2026-07-26";
    const birthday = rule({ freq: "yearly", startsOn: "2027-01-26" });
    const horizon = addDays(today, YEARLY_HORIZON_DAYS);
    expect(occurrences(birthday, today, horizon)).toStrictEqual(["2027-01-26"]);
  });

  it("на прежнем горизонте в два месяца тот же день рождения не виден", () => {
    // Ровно та причина, по которой на проде из тридцати поздравлений было видно четыре.
    const today = "2026-07-26";
    const birthday = rule({ freq: "yearly", startsOn: "2027-01-26" });
    expect(occurrences(birthday, today, addDays(today, 60))).toStrictEqual([]);
  });
});

describe(nth, () => {
  it("29 февраля в невисокосный год становится 28-м и возвращается в високосный", () => {
    const leapling = rule({ freq: "yearly", startsOn: "2028-02-29" });
    expect(nth(leapling, 0)).toBe("2028-02-29");
    // Съехав на 28-е, правило не остаётся там навсегда: число берётся из начала, а не из
    // предыдущего вхождения.
    expect(nth(leapling, 1)).toBe("2029-02-28");
    expect(nth(leapling, 2)).toBe("2030-02-28");
    expect(nth(leapling, 3)).toBe("2031-02-28");
    expect(nth(leapling, 4)).toBe("2032-02-29");
  });

  it("31-е число в коротком месяце становится последним днём", () => {
    const monthly = rule({ freq: "monthly", startsOn: "2026-01-31" });
    expect(nth(monthly, 0)).toBe("2026-01-31");
    expect(nth(monthly, 1)).toBe("2026-02-28");
    expect(nth(monthly, 2)).toBe("2026-03-31");
    expect(nth(monthly, 3)).toBe("2026-04-30");
  });

  it("месячное правило переходит через границу года", () => {
    const monthly = rule({ freq: "monthly", startsOn: "2026-11-15" });
    expect(nth(monthly, 1)).toBe("2026-12-15");
    expect(nth(monthly, 2)).toBe("2027-01-15");
    expect(nth(monthly, 14)).toBe("2028-01-15");
  });
});

function rule(
  patch: Partial<RecurRule> & { freq: RecurRule["freq"] },
): RecurRule {
  return { startsOn: "2026-07-24", endsOn: null, ...patch };
}
