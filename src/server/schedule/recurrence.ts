import type { Day, Recurrence } from "#src/domain/model.ts";
import { occurrences } from "#src/domain/recur.ts";
import { addDays } from "#src/domain/time.ts";
import { store } from "#src/server/db.ts";

// Материализация правил повторения в задачи.
//
// Правило не хранит «следующую дату»: каждый прогон пересчитывает вхождения на горизонт
// вперёд и заводит недостающие. Поэтому пропущенный прогон ничего не теряет — следующий
// догонит, — а повторный прогон ничего не дублирует: уникальный индекс
// `(recurrence_id, occurrence_on)` в БД, а не дисциплина вызывающего.

/**
 * Насколько вперёд заводим вхождения. 60 дней: напоминание должно попадаться на глаза
 * заранее, но бесконечный горизонт забил бы список задачами на годы вперёд.
 */
const HORIZON_DAYS = 60;

/**
 * Ежегодные правила живут по своему горизонту. Причина найдена на проде: из тридцати
 * заведённых поздравлений в проекте было видно ЧЕТЫРЕ, и выглядело это как потерянные дни
 * рождения, хотя правила стояли все. Просто у ежегодного правила в ближайшие два месяца
 * вхождения нет почти никогда.
 *
 * Общий горизонт поднимать нельзя: ежедневное правило на год вперёд — это три с половиной
 * сотни задач, то есть ровно та беда, от которой горизонт и защищает. Разной частоте —
 * разный горизонт, а не одно число на всех.
 *
 * Ровно 364, а не «год с запасом»: на 365 и больше правило, заведённое сегодня, завело бы
 * СРАЗУ ДВА вхождения — в этом году и в следующем, — и в проекте появились бы поздравления
 * с датой более чем через год. День рождения, до которого осталось 365 дней (то есть он был
 * вчера), подхватит завтрашний прогон: правило пересчитывается каждые сутки.
 */
const YEARLY_HORIZON_DAYS = 364;

/** Заводит недостающие вхождения по всем включённым правилам. Возвращает, сколько завёл. */
export async function materializeRecurrences(day: Day): Promise<number> {
  const rules = await store.recurrences();
  let made = 0;
  for (const rule of rules) {
    if (!rule.enabled) {
      continue;
    }
    made += await materializeOne(rule, day);
  }
  return made;
}

/** То же для одного правила — зовётся сразу после его создания или правки в вебе. */
export async function materializeOne(
  rule: Recurrence,
  day: Day,
): Promise<number> {
  const days = occurrences(rule, day, addDays(day, horizonOf(rule)));
  if (days.length === 0) {
    return 0;
  }
  // Уже заведённые вхождения спрашиваем один раз на правило: индекс защищает от гонки,
  // но ловить исключение на каждом дне ради нормального хода — дороже и шумнее.
  const existing = await store.occurrenceDays(rule.id);

  let made = 0;
  for (const on of days) {
    if (existing.has(on)) {
      continue;
    }
    await store.createTask({
      projectId: rule.projectId,
      title: rule.title,
      source: "rule",
      recurrenceId: rule.id,
      occurrenceOn: on,
      ...landing(rule, on),
    });
    made += 1;
  }
  return made;
}

/** Горизонт правила. Ежегодные — на год вперёд, всё остальное — на два месяца. */
function horizonOf(rule: Recurrence): number {
  return rule.freq === "yearly" ? YEARLY_HORIZON_DAYS : HORIZON_DAYS;
}

/**
 * Как вхождение попадает в день. Поздравления приземляются напоминанием: `remindersOn` уже
 * питает и утренний список, и `morningFacts` — дописывать под них ничего не нужно.
 */
function landing(
  rule: Recurrence,
  on: Day,
): {
  remindOn?: Day;
  remindTime?: string | null;
  eventOn?: Day;
  eventTime?: string | null;
  plannedFor?: Day;
} {
  if (rule.landsAs === "event") {
    return { eventOn: on, eventTime: rule.atTime };
  }
  if (rule.landsAs === "plan") {
    return { plannedFor: on };
  }
  return { remindOn: on, remindTime: rule.atTime };
}
