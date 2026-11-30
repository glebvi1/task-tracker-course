import { describe, expect, it } from "vitest";

import {
  addDays,
  addMonths,
  addYears,
  dayLabel,
  dayLabelFull,
  daysBetween,
  instantOf,
  isDay,
  monthDay,
  monthEnd,
  monthLabel,
  monthStart,
  moscowDay,
  moscowMinutes,
  moscowTime,
  weekEnd,
  weekLabel,
  weekStart,
  withinDays,
  yearEnd,
  yearLabel,
  yearStart,
} from "./time.ts";

// Вся арифметика ритма — утренний прогон, границы дня в отчётах, недельные отрезки — стоит
// на этом модуле, поэтому проверяются именно стыки: полночь по Москве (21:00 UTC), границы
// месяца и года, воскресенье как конец недели и включительность отрезков.

describe(moscowDay, () => {
  it("переводит календарь на московскую полночь — 21:00 UTC уже завтра", () => {
    expect(moscowDay(new Date("2026-07-24T20:59:59.000Z"))).toBe("2026-07-24");
    expect(moscowDay(new Date("2026-07-24T21:00:00.000Z"))).toBe("2026-07-25");
  });

  it("не переходит на летнее время: январь и июль сдвинуты одинаково", () => {
    expect(moscowDay(new Date("2026-01-14T21:30:00.000Z"))).toBe("2026-01-15");
    expect(moscowDay(new Date("2026-07-14T21:30:00.000Z"))).toBe("2026-07-15");
  });
});

describe(moscowTime, () => {
  it("показывает московские часы, а не часы машины", () => {
    expect(moscowTime(new Date("2026-07-24T21:00:00.000Z"))).toBe("00:00");
    expect(moscowTime(new Date("2026-07-25T05:00:00.000Z"))).toBe("08:00");
  });
});

describe(moscowMinutes, () => {
  it("считает минуты от московской полуночи — с ними сверяется расписание", () => {
    expect(moscowMinutes(new Date("2026-07-24T21:00:00.000Z"))).toBe(0);
    expect(moscowMinutes(new Date("2026-07-25T05:00:00.000Z"))).toBe(8 * 60);
    expect(moscowMinutes(new Date("2026-07-25T18:00:00.000Z"))).toBe(21 * 60);
  });
});

describe(instantOf, () => {
  it("московские календарные значения дают инстант UTC", () => {
    expect(instantOf("2026-07-25", "08:00")).toBe("2026-07-25T05:00:00.000Z");
    expect(instantOf("2026-07-25")).toBe("2026-07-24T21:00:00.000Z");
  });

  it("замкнут с разбором: инстант начала дня читается тем же днём", () => {
    const day = "2026-01-01";
    expect(moscowDay(new Date(instantOf(day)))).toBe(day);
    expect(moscowTime(new Date(instantOf(day)))).toBe("00:00");
  });

  it("даёт полуинтервал суток — граница принадлежит следующему дню", () => {
    const from = instantOf("2026-07-25");
    const to = instantOf(addDays("2026-07-25", 1));
    expect(moscowDay(new Date(to))).toBe("2026-07-26");
    expect(Date.parse(to) - Date.parse(from)).toBe(24 * 60 * 60 * 1000);
  });
});

describe(addDays, () => {
  it("переходит через границы месяца и года", () => {
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe(daysBetween, () => {
  it("считает сутки со знаком", () => {
    expect(daysBetween("2026-07-25", "2026-08-01")).toBe(7);
    expect(daysBetween("2026-08-01", "2026-07-25")).toBe(-7);
    expect(daysBetween("2026-07-25", "2026-07-25")).toBe(0);
  });
});

describe(weekStart, () => {
  // 2026-07-26 — воскресенье; неделя начинается с понедельника, поэтому оно относится к
  // предыдущему. Именно на этом месте ошибается расчёт с `getUTCDay() - 1` без поправки.
  it("воскресенье принадлежит уходящей неделе, понедельник — своей", () => {
    expect(weekStart("2026-07-26")).toBe("2026-07-20");
    expect(weekStart("2026-07-27")).toBe("2026-07-27");
    expect(weekStart("2026-07-25")).toBe("2026-07-20");
  });

  it("идемпотентен", () => {
    expect(weekStart(weekStart("2026-07-25"))).toBe(weekStart("2026-07-25"));
  });
});

describe(weekEnd, () => {
  it("неделя закрывается воскресеньем и длится ровно семь дней", () => {
    expect(weekEnd("2026-07-25")).toBe("2026-07-26");
    expect(weekEnd("2026-07-27")).toBe("2026-08-02");
    expect(daysBetween(weekStart("2026-07-25"), weekEnd("2026-07-25"))).toBe(6);
  });
});

describe(withinDays, () => {
  it("включает обе границы отрезка", () => {
    expect(withinDays("2026-07-20", "2026-07-20", "2026-07-26")).toBe(true);
    expect(withinDays("2026-07-26", "2026-07-20", "2026-07-26")).toBe(true);
    expect(withinDays("2026-07-19", "2026-07-20", "2026-07-26")).toBe(false);
    expect(withinDays("2026-07-27", "2026-07-20", "2026-07-26")).toBe(false);
  });
});

describe(isDay, () => {
  it("принимает существующие дни", () => {
    expect(isDay("2026-07-25")).toBe(true);
    expect(isDay("2024-02-29")).toBe(true);
  });

  it("отвергает несуществующие и криво записанные", () => {
    expect(isDay("2026-02-30")).toBe(false);
    expect(isDay("2026-13-01")).toBe(false);
    expect(isDay("2026-7-5")).toBe(false);
    expect(isDay("25.07.2026")).toBe(false);
    expect(isDay("")).toBe(false);
  });
});

describe(monthDay, () => {
  it("отрезает год — в CRM его для дня рождения нет", () => {
    expect(monthDay("2026-07-25")).toBe("07-25");
  });
});

describe(dayLabel, () => {
  it("склоняет месяц и не печатает ведущий ноль", () => {
    expect(dayLabel("2026-07-05")).toBe("5 июля");
    expect(dayLabel("2026-12-31")).toBe("31 декабря");
  });
});

describe(dayLabelFull, () => {
  it("добавляет день недели", () => {
    expect(dayLabelFull("2026-07-27")).toBe("понедельник, 27 июля");
    expect(dayLabelFull("2026-07-26")).toBe("воскресенье, 26 июля");
  });
});

describe(weekLabel, () => {
  it("подписывает неделю её границами, а не переданным днём", () => {
    expect(weekLabel("2026-07-23")).toBe("20 июля — 26 июля");
    expect(weekLabel("2026-07-20")).toBe(weekLabel("2026-07-26"));
  });
});

describe(monthStart, () => {
  it("сводит любой день месяца к первому числу", () => {
    expect(monthStart("2026-07-26")).toBe("2026-07-01");
    expect(monthStart("2026-07-01")).toBe("2026-07-01");
  });
});

describe(monthEnd, () => {
  it("знает длину месяца, не считая её руками", () => {
    expect(monthEnd("2026-07-10")).toBe("2026-07-31");
    expect(monthEnd("2026-04-10")).toBe("2026-04-30");
    expect(monthEnd("2026-12-01")).toBe("2026-12-31");
  });

  it("различает февраль високосного и обычного года", () => {
    expect(monthEnd("2027-02-05")).toBe("2027-02-28");
    expect(monthEnd("2028-02-05")).toBe("2028-02-29");
  });
});

describe(addMonths, () => {
  it("шагает месяцами от первого числа", () => {
    expect(addMonths("2026-07-26", -1)).toBe("2026-06-01");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-01");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-01");
  });
});

describe(monthLabel, () => {
  it("называет месяц в именительном падеже и с годом", () => {
    expect(monthLabel("2026-07-01")).toBe("июль 2026");
    expect(monthLabel("2026-01-31")).toBe("январь 2026");
  });
});

describe(yearStart, () => {
  it("сводит любой день года к первому января", () => {
    expect(yearStart("2026-07-26")).toBe("2026-01-01");
  });
});

describe(yearEnd, () => {
  it("возвращает последний день того же года", () => {
    expect(yearEnd("2026-01-01")).toBe("2026-12-31");
  });
});

describe(addYears, () => {
  it("шагает годами и нормализует дату", () => {
    expect(addYears("2026-07-26", -1)).toBe("2025-01-01");
    expect(addYears("2026-07-26", 2)).toBe("2028-01-01");
  });
});

describe(yearLabel, () => {
  it("показывает только номер года", () => {
    expect(yearLabel("2026-07-26")).toBe("2026");
  });
});
