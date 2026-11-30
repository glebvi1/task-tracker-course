import type { Day } from "#src/domain/model.ts";
import { moscowDay, moscowMinutes } from "#src/domain/time.ts";
import { config } from "#src/server/config.ts";
import { errorText } from "#src/server/result.ts";

// Когда наступают узловые моменты дня. Что в них происходит — дело `jobs.ts`.
//
// Тик раз в минуту, а не таймер до ближайшего момента: процесс могли поднять в 08:30, и
// пропущенный утренний прогон должен уйти сразу, а не через сутки. Поэтому `dueJobs` отвечает
// не «наступило ровно сейчас», а «время уже пришло сегодня». Обычные прогоны гасятся через
// `job_run`, недельный снимок — уникальным периодом и собственным outbox.

/**
 * Когда бот пинает по напоминаниям. Три слота, а не один: напоминание — это дело, которое
 * надо сделать, и утренний пинок легко проспать. Следующие слоты молчат, если на предыдущий
 * ответили, — это решает `jobs.runReminders` по отметкам в `remind_ping`.
 */
const REMIND_SLOTS = ["morning", "day", "evening"] as const;
export type RemindSlot = (typeof REMIND_SLOTS)[number];

export type JobKind =
  | "morning"
  | "nudge"
  | "weekly"
  | "monthly"
  | `remind-${RemindSlot}`;

const TICK_MS = 60_000;

/** Запускает планировщик и возвращает функцию остановки. Всё время — московское. */
export function startScheduler(): () => void {
  const timer = setInterval(function beat() {
    void tick(new Date());
  }, TICK_MS);

  // Первый тик сразу: пропущенное за сегодня догоняется при старте, а не в следующую минуту.
  void tick(new Date());

  return function stop() {
    clearInterval(timer);
  };
}

/** Расписание в минутах от полуночи — так его сравнивать с `moscowMinutes`. */
export interface Schedule {
  readonly morning: number;
  readonly nudge: number;
  readonly weekly: number;
  readonly monthly: number;
  /** Число месяца, в которое собирается месячный отчёт. */
  readonly monthlyDay: number;
  readonly remind: Readonly<Record<RemindSlot, number>>;
}

const SCHEDULE: Schedule = {
  morning: minutesOf(config.schedule.morningAt, 8 * 60),
  nudge: minutesOf(config.schedule.nudgeAt, 21 * 60),
  weekly: minutesOf(config.schedule.weeklyAt, 12 * 60),
  monthly: minutesOf(config.schedule.monthlyAt, 20 * 60),
  // Не больше 28: 29–31 числа есть не в каждом месяце, и месячный отчёт молча не собирался бы.
  monthlyDay: within(config.schedule.monthlyDay, 1, 28, 1),
  remind: {
    morning: minutesOf(config.schedule.remindMorningAt, 8 * 60),
    day: minutesOf(config.schedule.remindDayAt, 15 * 60),
    evening: minutesOf(config.schedule.remindEveningAt, 20 * 60),
  },
};

/**
 * Дозрело ли напоминание к слоту. Напоминание с явным временем не дёргаем раньше него: пинать
 * в 08:00 про звонок в 14:30 бессмысленно — такое дозреет к дневному слоту.
 *
 * Последний слот берёт всё, что осталось, независимо от времени: иначе «напомни в 23:00» не
 * получило бы ни одного пинка за день — ни одного слота позже него просто нет.
 */
export function remindRipe(
  remindTime: string | null,
  slot: RemindSlot,
  schedule: Schedule = SCHEDULE,
): boolean {
  if (remindTime === null || slot === REMIND_SLOTS[REMIND_SLOTS.length - 1]) {
    return true;
  }
  return remindTime <= slotAt(slot, schedule);
}

/** Время слота как `HH:MM` — в том же виде, в каком время хранит задача. */
function slotAt(slot: RemindSlot, schedule: Schedule): string {
  const minutes = schedule.remind[slot];
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Целое из окружения в заданных границах. Вне границ — умолчание, а не молчаливый сдвиг ритма. */
function within(x: number, min: number, max: number, fallback: number): number {
  return Number.isInteger(x) && x >= min && x <= max ? x : fallback;
}

const SYNC_MINUTES = minutesOf(config.google.syncAt, 7 * 60 + 40);

/**
 * Прогоны, чьё время сегодня уже наступило. Вечернего отчёта здесь нет намеренно: он приходит
 * по триггеру — после записи дневника, — а не по часам.
 */
export function dueJobs(
  day: Day,
  nowMinutes: number,
  schedule: Schedule = SCHEDULE,
): readonly JobKind[] {
  const due: JobKind[] = [];
  if (nowMinutes >= schedule.morning) {
    due.push("morning");
  }
  // Пинки по напоминаниям — исключение из общего правила «время уже пришло сегодня»: из
  // дозревших слотов запускается только ПОСЛЕДНИЙ. Слоты не независимые прогоны, а ступени
  // одной эскалации, и процесс, поднятый в 21:00, должен догнать вечерний пинок, а не
  // прислать три одинаковых сообщения подряд.
  //
  // Идёт после утреннего списка: сначала человек видит день целиком, потом отдельные пинки
  // по делам из него.
  const ripe = REMIND_SLOTS.filter(function passed(slot) {
    return nowMinutes >= schedule.remind[slot];
  });
  const last = ripe.at(-1);
  if (last !== undefined) {
    due.push(`remind-${last}`);
  }
  if (nowMinutes >= schedule.nudge) {
    due.push("nudge");
  }
  // В воскресенье граница наступает ровно в `WEEKLY_AT`. В любой последующий день уже есть
  // закрытая неделя, поэтому поднятый после простоя сервис догоняет её сразу, а не ждёт
  // следующего вечера. Unique-снимки и недельный outbox гасят минутные повторы.
  const sunday = new Date(`${day}T00:00:00.000Z`).getUTCDay() === 0;
  if ((sunday && nowMinutes >= schedule.weekly) || !sunday) {
    due.push("weekly");
  }
  if (
    Number(day.slice(8)) === schedule.monthlyDay &&
    nowMinutes >= schedule.monthly
  ) {
    due.push("monthly");
  }
  return due;
}

async function tick(at: Date): Promise<void> {
  const day = moscowDay(at);
  const minutes = moscowMinutes(at);
  // Синхронизация Google живёт вне `dueJobs`: она ничего не шлёт в чат и не является узловым
  // моментом дня — это подготовка данных, от которой утренний отчёт просто зависит.
  const syncDue = minutes >= SYNC_MINUTES;
  const due = dueJobs(day, minutes);
  if (!syncDue && due.length === 0) {
    return;
  }

  // Прогоны тянут за собой ментора, БД и Телеграм. В тике они нужны только в момент
  // срабатывания, поэтому модуль подгружается лениво — дальше импорт закеширован.
  const jobs = await import("#src/server/schedule/jobs.ts");
  if (syncDue) {
    try {
      await jobs.runGoogle(day);
    } catch (e: unknown) {
      console.error("синхронизация Google упала:", errorText(e));
    }
    // После сверки с CRM, а не до: новые правила поздравлений должны материализоваться
    // тем же прогоном, иначе первое вхождение появилось бы только через сутки.
    try {
      await jobs.runRecurring(day);
    } catch (e: unknown) {
      console.error("материализация регулярных задач упала:", errorText(e));
    }
  }
}

/** `"08:00"` → 480. Кривое значение из окружения не должно молча сдвигать ритм на полночь. */
function minutesOf(text: string, fallback: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) {
    return fallback;
  }
  const [, rawHours, rawMinutes] = match;
  const hours = Number(rawHours);
  const minutes = Number(rawMinutes);
  if (hours > 23 || minutes > 59) {
    return fallback;
  }
  return hours * 60 + minutes;
}
