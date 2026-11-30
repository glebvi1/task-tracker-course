import * as v from "valibot";

import type { Day, Task } from "#src/domain/model.ts";
import { DaySchema } from "#src/domain/model.ts";
import { addDays, dayLabel, moscowDay } from "#src/domain/time.ts";
import { store } from "#src/server/db.ts";
import type { InlineKeyboard } from "#src/server/telegram/api.ts";
import { escapeHtml } from "#src/server/telegram/render.ts";

// Пинок по напоминанию: одно напоминание — одно сообщение с двумя кнопками.
//
// Зачем отдельное сообщение, если напоминание и так стоит в списке дня: в общем списке оно
// теряется среди выбранных задач, а напоминание — это дело с фиксированным днём, мимо которого
// нельзя пройти. Поэтому оно приходит ещё и штучно и не отстаёт, пока на него не ответили:
// утром, днём и вечером (`REMIND_SLOTS` в `schedule/clock.ts`).
//
// Здесь и разметка сообщения, и разбор нажатия, и его применение — всё, что знает про пинок.
// Планировщик (`schedule/jobs.ts`) берёт отсюда текст с клавиатурой, бот (`telegram/bot.ts`) —
// разбор колбэка; друг о друге они не знают.

/**
 * Что человек нажал. `undone` — «не сделал»: напоминание переезжает на завтра, а не молча
 * исчезает вместе с сегодняшним днём. Дело, о котором просили напомнить, не должно теряться —
 * ради этого пинок и заведён.
 */
export type RemindAnswer = "done" | "undone";

export interface RemindCallback {
  readonly answer: RemindAnswer;
  /** День пинка, а не сегодняшний: кнопку могли нажать на вчерашнем сообщении. */
  readonly day: Day;
  readonly taskId: string;
}

/** Результат нажатия: что показать вместо пинка и какие сообщения переписать. */
export interface RemindResult {
  readonly text: string;
  /** Пинков за день до трёх — кнопки на всех должны погаснуть, а не только на нажатом. */
  readonly messages: readonly number[];
}

/** Сообщение пинка: дело, время и проект — всё, чтобы решить, не открывая трекер. */
export function renderRemindPing(task: Task, projectName: string): string {
  const at =
    task.remindTime === null ? "" : `${escapeHtml(task.remindTime)} · `;
  const where = projectName === "" ? "" : escapeHtml(projectName);
  const under = `${at}${where}`;
  return [
    "⏰ <b>Напоминание</b>",
    escapeHtml(task.title),
    ...(under === "" ? [] : [under]),
    "",
    "Сделал?",
  ].join("\n");
}

const DONE_PREFIX = "rd";
const UNDONE_PREFIX = "ru";

/** В кнопку кладём только ключ: `callback_data` — 64 байта, а кириллица в них по два. */
export function remindKeyboard(taskId: string, day: Day): InlineKeyboard {
  return [
    [
      { data: `${DONE_PREFIX}:${day}:${taskId}`, text: "✅ Сделано" },
      { data: `${UNDONE_PREFIX}:${day}:${taskId}`, text: "↷ Не сделано" },
    ],
  ];
}

/** Разбирает `callback_data`. `null` — нажали не на пинок, колбэк разберёт кто-то другой. */
export function remindCallback(data: string): RemindCallback | null {
  const parts = data.split(":");
  if (parts.length !== 3) {
    return null;
  }
  const [prefix, day, taskId] = parts;
  if (taskId === "") {
    return null;
  }
  if (!v.is(DaySchema, day)) {
    return null;
  }
  if (prefix === DONE_PREFIX) {
    return { answer: "done", day, taskId };
  }
  if (prefix === UNDONE_PREFIX) {
    return { answer: "undone", day, taskId };
  }
  return null;
}

/**
 * Применяет нажатие. `null` — задачи больше нет: напоминание удалили из веба, пока сообщение
 * висело в чате.
 */
export async function applyRemindAnswer(
  callback: RemindCallback,
): Promise<RemindResult | null> {
  const task = await store.task(callback.taskId);
  if (task === null) {
    return null;
  }

  const messages = await store.answerRemindPings(
    callback.taskId,
    callback.day,
    callback.answer,
  );
  // Ответ уже был записан — второе нажатие не должно переигрывать закрытие задачи или
  // отодвигать напоминание ещё на сутки. Само сообщение при этом всё равно перерисуем.
  if (messages === null) {
    return { messages: [], text: settled(task) };
  }

  // Сообщение висит в чате с живыми кнопками, а задачу тем временем могли закрыть, убить или
  // снять с неё напоминание из веба. Веб — источник правды: кнопка вчерашнего пинка не должна
  // переписывать `doneAt` (задача уехала бы в чужой день отчёта), воскрешать убитую или
  // возвращать напоминание, которое только что убрали.
  if (task.status === "done" || task.status === "killed") {
    return { messages, text: settled(task) };
  }
  if (callback.answer === "undone" && task.remindOn === null) {
    return { messages, text: settled(task) };
  }

  if (callback.answer === "done") {
    await store.updateTask(task.id, {
      doneAt: new Date().toISOString(),
      status: "done",
    });
    return { messages, text: doneText(task) };
  }

  // Переносим от сегодняшнего дня, а не от дня пинка: кнопку могли нажать на старом сообщении,
  // и «завтра» относительно позавчера отправило бы напоминание в прошлое.
  const next = addDays(moscowDay(), 1);
  await store.updateTask(task.id, { remindOn: next });
  return { messages, text: undoneText(task, next) };
}

function doneText(task: Task): string {
  return ["✅ <b>Сделано</b>", escapeHtml(task.title)].join("\n");
}

function undoneText(task: Task, next: Day): string {
  return [
    "↷ <b>Не сделано</b>",
    escapeHtml(task.title),
    `Напомню снова ${escapeHtml(dayLabel(next))}.`,
  ].join("\n");
}

/** Что показать вместо кнопок, когда судьба дела уже решена. Состояние берём из самой задачи. */
function settled(task: Task): string {
  if (task.status === "done") {
    return doneText(task);
  }
  if (task.status === "killed") {
    return ["✖ <b>Убрано</b>", escapeHtml(task.title)].join("\n");
  }
  if (task.remindOn === null) {
    return ["🔕 <b>Напоминание снято</b>", escapeHtml(task.title)].join("\n");
  }
  return undoneText(task, task.remindOn);
}
