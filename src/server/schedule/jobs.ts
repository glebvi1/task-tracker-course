import type { Day } from "#src/domain/model.ts";
import { addDays, monthDay, monthStart } from "#src/domain/time.ts";
import { config } from "#src/server/config.ts";
import { store } from "#src/server/db.ts";
import { buildGoalActionBriefs } from "#src/server/goal-report/brief.ts";
import {
  buildGoalWeeklyReport,
  completedWeekStart,
  missedWeekStarts,
} from "#src/server/goal-report/generate.ts";
import { deliverGoalWeeklyReports } from "#src/server/goal-report/telegram.ts";
import { syncAll } from "#src/server/google/sync.ts";
import { buildReport } from "#src/server/mentor/report.ts";
import type { RemindSlot } from "#src/server/schedule/clock.ts";
import { remindRipe } from "#src/server/schedule/clock.ts";
import { materializeRecurrences } from "#src/server/schedule/recurrence.ts";
import { sendMessage } from "#src/server/telegram/api.ts";
import {
  remindKeyboard,
  renderRemindPing,
} from "#src/server/telegram/remind.ts";
import {
  type DayPlan,
  renderNudge,
  renderReport,
  renderTodayList,
} from "#src/server/telegram/render.ts";

// Что именно происходит в узловые моменты дня и недели. Когда это происходит — дело `clock.ts`.
//
// Каждый прогон начинается с `claimJob`: идемпотентность живёт в БД, а не в памяти процесса.
// Иначе перезапуск сервера в 08:05 прислал бы второй утренний отчёт, а тик раз в минуту —
// двадцатый.

/**
 * 07:40 — обновление контактов и контекста проектов из таблиц.
 */
export async function runGoogle(day: Day): Promise<void> {
  if (!(await store.claimJob("sync", day))) {
    return;
  }
  for (const line of await syncAll()) {
    console.log(`синхронизация — ${line}`);
  }
}

/**
 * Регулярные задачи — вхождения правил на горизонт вперёд. Свой `claimJob`, а не общий с
 * Google: упавшая CRM не должна лишать человека уже заведённых правил, и наоборот.
 */
export async function runRecurring(day: Day): Promise<void> {
  if (!(await store.claimJob("recurrence", day))) {
    return;
  }
  const made = await materializeRecurrences(day);
  if (made > 0) {
    console.log(`регулярные задачи — заведено ${String(made)}`);
  }
}

/** 08:00 — список задач на сегодня и наставление ментора. */
export async function runMorning(day: Day): Promise<void> {
  if (!(await store.claimJob("morning", day))) {
    return;
  }

  const plan = await dayPlan(day);
  await send(renderTodayList(plan));

  // Разбор идёт вторым сообщением и без цифр: конкретика уже в списке выше, а наставление
  // читается отдельно. Если модель недоступна, `mentorText` пуст — тогда и слать нечего.
  const report = await buildReport("morning", day);
  if (report.mentorText.trim() !== "") {
    await send(renderReport(report, { facts: false }));
  }
}

/** 21:00 — задач на завтра не выбрано или их очевидно мало. */
export async function runNudge(day: Day): Promise<void> {
  // Занимаем прогон до проверки порога: решение «пинать или нет» принимается один раз за день,
  // иначе снятая в 21:05 галочка внезапно родила бы пинок.
  if (!(await store.claimJob("nudge", day))) {
    return;
  }

  const planned = await store.plannedFor(addDays(day, 1));
  const open = planned.filter(function unfinished(task) {
    return task.status !== "done" && task.status !== "killed";
  });
  if (open.length >= config.schedule.nudgeThreshold) {
    return;
  }
  await send(renderNudge(open.length, config.telegram.mention));
}

/**
 * Пинок по напоминаниям: каждое — отдельным сообщением с кнопками «сделано / не сделано».
 * Слотов три (08:00, 15:00, 20:00), и дневной с вечерним молчат по тем напоминаниям, на
 * которые уже ответили: смысл пинка — довести дело до отметки, а не напомнить о себе трижды.
 *
 * За один тик выполняется только последний дозревший слот — это решает `dueJobs`, иначе
 * поднятый вечером процесс догнал бы все три сразу.
 */
export async function runReminders(day: Day, slot: RemindSlot): Promise<void> {
  if (!(await store.claimJob(`remind-${slot}`, day))) {
    return;
  }

  const [reminders, answered, projects] = await Promise.all([
    store.remindersOn(day),
    store.answeredReminders(day),
    store.projects(),
  ]);
  const named = new Map(
    projects.map(function pair(project) {
      // Служебный проект — приёмник напоминаний, его имя в пинке ничего не объясняет.
      return [project.id, project.system ? "" : project.name] as const;
    }),
  );

  for (const task of reminders) {
    if (answered.has(task.id) || !remindRipe(task.remindTime, slot)) {
      continue;
    }
    if (!(await store.claimRemindPing(task.id, day, slot))) {
      continue;
    }

    const sent = await sendMessage(
      renderRemindPing(task, named.get(task.projectId) ?? ""),
      { keyboard: remindKeyboard(task.id, day) },
    );
    if (!sent.ok) {
      // Отметку снимаем: строка в `remind_ping` означает «сообщение отправлено», а его нет.
      // Оставленная, она соврала бы истории дня и попала бы в ответ пустым `message_id`.
      // Само дело не потеряется — его дожмёт следующий слот.
      console.error("пинок по напоминанию не ушёл:", sent.error);
      await store.dropRemindPing(task.id, day, slot);
      continue;
    }
    await store.setRemindPingMessage(task.id, day, slot, sent.value);
  }
}

/**
 * Вечерний отчёт. Приходит не по времени, а по триггеру: появилась запись дневника за день.
 * Так и просил пользователь — без его голосовухи отчёта нет.
 */
export async function runEvening(day: Day): Promise<void> {
  if (!(await store.claimJob("evening", day))) {
    return;
  }
  const report = await buildReport("evening", day);
  await send(renderReport(report));
}

/**
 * Первый запуск берёт последнюю полностью завершённую неделю. Дальше идём от последнего
 * сохранённого периода до целевого по порядку: долгий простой не оставляет дыр в истории.
 * Снимок и доставка идемпотентны независимо — отказ Telegram не запускает Codex второй раз.
 */
export async function runWeekly(day: Day): Promise<void> {
  const [monthReports, yearReports] = await Promise.all([
    store.goalWeeklyReports("month"),
    store.goalWeeklyReports("year"),
  ]);
  const target = completedWeekStart(day);
  const periods = new Set([
    target,
    ...missedWeekStarts(day, monthReports),
    ...missedWeekStarts(day, yearReports),
  ]);
  for (const periodStart of [...periods].sort()) {
    const reports = await Promise.all([
      buildGoalWeeklyReport(periodStart, "year"),
      buildGoalWeeklyReport(periodStart, "month"),
    ]);
    await buildGoalActionBriefs(reports);
    await deliverGoalWeeklyReports(periodStart, reports);
  }
}

/**
 * Месячный отчёт. Собирается 1-го числа за ПРЕДЫДУЩИЙ месяц: он уже закрыт, добирать нечего.
 * Отметка прогона — по дню запуска, как у недельного.
 */
export async function runMonthly(day: Day): Promise<void> {
  if (!(await store.claimJob("monthly", day))) {
    return;
  }
  // Последний день прошлого месяца: `buildReport` сам сведёт его к первому числу.
  const report = await buildReport("monthly", addDays(monthStart(day), -1));
  await send(renderReport(report));
}

/** Слепок дня для утреннего списка и команды `/today`. */
export async function dayPlan(day: Day): Promise<DayPlan> {
  const [tasks, events, reminders, birthdays, projects] = await Promise.all([
    store.plannedFor(day),
    store.eventsOn(day),
    store.remindersOn(day),
    store.birthdaysOn(monthDay(day)),
    store.projects(),
  ]);
  const projectNames = new Map(
    projects.map(function pair(project) {
      return [project.id, project.name] as const;
    }),
  );
  return { day, tasks, events, reminders, birthdays, projectNames };
}

/** Отправка «в группу»: чат один и берётся из конфигурации, а отказ доставки — не повод падать. */
async function send(text: string): Promise<void> {
  const sent = await sendMessage(text);
  if (!sent.ok) {
    console.error("сообщение не ушло:", sent.error);
  }
}
