import { describe, expect, it } from "vitest";

import { dueJobs, remindRipe, type Schedule } from "./clock.ts";

// Расписание задаётся явно: иначе тест зависел бы от окружения, в котором его запустили.
const SCHEDULE: Schedule = {
  monthly: 20 * 60,
  monthlyDay: 1,
  morning: 8 * 60,
  nudge: 21 * 60,
  remind: { day: 15 * 60, evening: 20 * 60, morning: 8 * 60 },
  weekly: 20 * 60,
};

// Дни подобраны так, чтобы день недели и число месяца не совпадали случайно:
// 15 июля 2026 — среда, 19 июля — воскресенье, 1 июля — среда, 1 ноября 2026 — воскресенье.
const WEDNESDAY = "2026-07-15";
const SUNDAY = "2026-07-19";
const FIRST_WEDNESDAY = "2026-07-01";
const FIRST_SUNDAY = "2026-11-01";

describe(dueJobs, () => {
  it("после воскресного простоя догоняет недельный отчёт сразу при подъёме", () => {
    expect(dueJobs(WEDNESDAY, 7 * 60 + 59, SCHEDULE)).toStrictEqual(["weekly"]);
  });

  it("запускает ровно в назначенную минуту", () => {
    expect(dueJobs(WEDNESDAY, 8 * 60, SCHEDULE)).toStrictEqual([
      "morning",
      "remind-morning",
      "weekly",
    ]);
  });

  it("считает прогон наступившим и позже — процесс мог подняться в 08:30", () => {
    expect(dueJobs(WEDNESDAY, 8 * 60 + 30, SCHEDULE)).toStrictEqual([
      "morning",
      "remind-morning",
      "weekly",
    ]);
  });

  // Слоты пинков — ступени одной эскалации, а не независимые прогоны: из дозревших
  // запускается только последний. Иначе процесс, поднятый вечером, прислал бы по каждому
  // напоминанию три одинаковых сообщения подряд.
  it("днём пинает дневным слотом, а не утренним вдогонку", () => {
    expect(dueJobs(WEDNESDAY, 15 * 60, SCHEDULE)).toStrictEqual([
      "morning",
      "remind-day",
      "weekly",
    ]);
  });

  it("вечером берёт только вечерний слот и добавляет пинок про завтра", () => {
    expect(dueJobs(WEDNESDAY, 21 * 60 + 5, SCHEDULE)).toStrictEqual([
      "morning",
      "remind-evening",
      "nudge",
      "weekly",
    ]);
  });

  it("в воскресенье до назначенного часа недельная проверка ещё не наступила", () => {
    expect(dueJobs(SUNDAY, 19 * 60 + 59, SCHEDULE)).not.toContain("weekly");
  });

  it("после назначенного часа проверяет завершённую неделю в любой день", () => {
    expect(dueJobs(WEDNESDAY, 20 * 60, SCHEDULE)).toStrictEqual([
      "morning",
      "remind-evening",
      "weekly",
    ]);
  });

  it("первого числа после назначенного часа добавляет месячный", () => {
    expect(dueJobs(FIRST_WEDNESDAY, 20 * 60, SCHEDULE)).toStrictEqual([
      "morning",
      "remind-evening",
      "weekly",
      "monthly",
    ]);
  });

  it("первого числа до назначенного часа месячный ещё не наступил", () => {
    expect(dueJobs(FIRST_WEDNESDAY, 19 * 60 + 59, SCHEDULE)).not.toContain(
      "monthly",
    );
  });

  it("не первого числа месячный не собирает даже поздно вечером", () => {
    expect(dueJobs(WEDNESDAY, 23 * 60 + 59, SCHEDULE)).not.toContain("monthly");
  });

  // Первое число, выпавшее на воскресенье, — единственный день, когда оба отчёта за период
  // приходят вместе. Проверяем, что один не подавляет другой.
  it("первого числа в воскресенье собирает и недельный, и месячный", () => {
    expect(dueJobs(FIRST_SUNDAY, 20 * 60, SCHEDULE)).toStrictEqual([
      "morning",
      "remind-evening",
      "weekly",
      "monthly",
    ]);
  });

  it("вечернего отчёта в расписании нет — он приходит по дневнику", () => {
    expect(dueJobs(SUNDAY, 23 * 60 + 59, SCHEDULE)).not.toContain("evening");
  });
});

describe(remindRipe, () => {
  it("напоминание без времени дозревает в любом слоте", () => {
    expect(remindRipe(null, "morning", SCHEDULE)).toBe(true);
  });

  it("звонок в 14:30 пропускает утро и дозревает днём", () => {
    expect(remindRipe("14:30", "morning", SCHEDULE)).toBe(false);
    expect(remindRipe("14:30", "day", SCHEDULE)).toBe(true);
  });

  // Слота позже вечернего нет, поэтому фильтровать по времени в нём нельзя: «напомни в 23:00»
  // иначе не получило бы за день ни одного пинка.
  it("вечерний слот берёт всё, что осталось, даже с более поздним временем", () => {
    expect(remindRipe("23:00", "morning", SCHEDULE)).toBe(false);
    expect(remindRipe("23:00", "day", SCHEDULE)).toBe(false);
    expect(remindRipe("23:00", "evening", SCHEDULE)).toBe(true);
  });

  it("ровно в минуту слота напоминание уже дозрело", () => {
    expect(remindRipe("15:00", "day", SCHEDULE)).toBe(true);
  });
});
