import type { Day } from "#src/domain/model.ts";
import { addDays, daysBetween } from "#src/domain/time.ts";

// Правило повторения и его вхождения. Здесь только календарная арифметика — ни БД, ни сети:
// правила материализуются задачами, и ошибка в датах стоила бы пропущенного поздравления,
// поэтому вся логика чистая и покрыта тестами целиком.
//
// Правило НЕ хранит «следующую дату». Хранимый указатель пришлось бы двигать фоновым
// процессом, и один пропущенный прогон разрывал бы цепочку — ровно та причина, по которой
// «на завтра» в этой системе день, а не флаг. Вместо указателя каждое вхождение вычисляется
// от `startsOn` по номеру, поэтому пропуск прогона ничего не теряет: следующий догонит.

/** Шага («раз в две недели») намеренно нет: он не заказан, а колонка добавится одной строкой. */
export type RecurFreq = "daily" | "weekly" | "monthly" | "yearly";

export interface RecurRule {
  readonly freq: RecurFreq;
  /** Первое вхождение. От него отсчитываются все остальные — в том числе число месяца. */
  readonly startsOn: Day;
  /** Последнее вхождение включительно. `null` — бессрочно. */
  readonly endsOn: Day | null;
}

/**
 * Страховка от кривых данных: без неё правило с `endsOn` в 2200 году крутило бы цикл
 * миллионы раз. Горизонт материализации — 60 дней, столько вхождений оттуда не приходит
 * даже у ежедневного правила.
 */
const MAX_OCCURRENCES = 400;

/** Дни, в которые правило срабатывает внутри отрезка `[from, to]` включительно. */
export function occurrences(rule: RecurRule, from: Day, to: Day): Day[] {
  if (to < from || to < rule.startsOn) {
    return [];
  }
  const last = rule.endsOn === null ? to : min(to, rule.endsOn);
  if (last < rule.startsOn) {
    return [];
  }

  const found: Day[] = [];
  // Оценка снизу: с неё начинаем перебор, чтобы не идти от `startsOn` (у дня рождения это
  // может быть 1990 год). Занижаем на шаг — округление не должно перепрыгнуть вхождение.
  let n = Math.max(0, estimate(rule, from) - 1);
  for (let step = 0; step < MAX_OCCURRENCES; step += 1) {
    const day = nth(rule, n);
    if (day > last) {
      break;
    }
    if (day >= from) {
      found.push(day);
    }
    n += 1;
  }
  return found;
}

/** `n`-е вхождение правила, считая от нулевого — самого `startsOn`. */
export function nth(rule: RecurRule, n: number): Day {
  const { freq, startsOn } = rule;
  if (freq === "daily") {
    return addDays(startsOn, n);
  }
  if (freq === "weekly") {
    // Неделя — это тот же день недели, что у `startsOn`: отдельного поля для него не нужно.
    return addDays(startsOn, n * 7);
  }

  const year = Number(startsOn.slice(0, 4));
  const month = Number(startsOn.slice(5, 7));
  const dayOfMonth = Number(startsOn.slice(8, 10));
  if (freq === "monthly") {
    return clamped(year, month + n, dayOfMonth);
  }
  return clamped(year + n, month, dayOfMonth);
}

/**
 * Дата с поправкой на длину месяца: 31-е в апреле становится 30-м, 29 февраля в невисокосный
 * год — 28-м. Число месяца всегда берётся из `startsOn`, а не из предыдущего вхождения, —
 * иначе 29 февраля один раз съехало бы на 28-е и осталось там навсегда.
 */
function clamped(year: number, month1: number, dayOfMonth: number): Day {
  // Месяцы за пределами года переносим сами: `month1` приходит как `month + n` и может быть
  // хоть 40-м, хоть нулевым.
  const shifted = month1 - 1;
  const y = year + Math.floor(shifted / 12);
  const m = shifted - Math.floor(shifted / 12) * 12;
  const length = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const d = Math.min(dayOfMonth, length);
  return `${pad(y, 4)}-${pad(m + 1, 2)}-${pad(d, 2)}`;
}

/** Сколько шагов правила укладывается от `startsOn` до `day`. Оценка снизу, не точная. */
function estimate(rule: RecurRule, day: Day): number {
  const { freq, startsOn } = rule;
  if (day <= startsOn) {
    return 0;
  }
  if (freq === "daily") {
    return daysBetween(startsOn, day);
  }
  if (freq === "weekly") {
    return Math.floor(daysBetween(startsOn, day) / 7);
  }
  const months =
    (Number(day.slice(0, 4)) - Number(startsOn.slice(0, 4))) * 12 +
    (Number(day.slice(5, 7)) - Number(startsOn.slice(5, 7)));
  return freq === "monthly" ? months : Math.floor(months / 12);
}

function min(a: Day, b: Day): Day {
  return a < b ? a : b;
}

function pad(x: number, width: number): string {
  return String(x).padStart(width, "0");
}
