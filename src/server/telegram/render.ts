import type {
  Contact,
  Day,
  Draft,
  Intent,
  Report,
  Task,
} from "#src/domain/model.ts";
import {
  addDays,
  dayLabel,
  dayLabelFull,
  monthLabel,
  weekLabel,
} from "#src/domain/time.ts";
import { OWNER } from "#src/server/owner.ts";
import { MISC_PROJECT } from "#src/server/seed.ts";

// Как выглядят сообщения бота. Здесь только чистые функции: ни сети, ни БД — за счёт этого
// формулировки и разрезание длинных текстов покрыты тестами, а бот с планировщиком остаются
// тонкими и занимаются исключительно доставкой.
//
// Всё уходит в Телеграм с `parse_mode: "HTML"`, поэтому действует одно сквозное правило: любая
// строка из внешнего мира (расшифровка речи, ответ модели, название задачи) проходит через
// `escapeHtml`, а теги добавляются только шаблонами этого модуля. Тогда чужой текст с «<» или
// «&» не ломает разметку — Телеграм отбивает сообщение с неразобранной сущностью целиком.

/** Что показать рядом с пунктами карточки, чтобы вместо идентификаторов были имена. */
export interface DraftContext {
  readonly today: Day;
  readonly projectNames: ReadonlyMap<string, string>;
  readonly taskTitles: ReadonlyMap<string, string>;
  /** Заголовки спринтов с датами: в карточке спринт должен читаться, а не быть строкой id. */
  readonly sprintTitles: ReadonlyMap<string, string>;
}

/** Карточка «вот что я понял» — её пользователь подтверждает или правит следующей репликой. */
export function renderDraft(draft: Draft, context: DraftContext): string {
  const lines = ["🗒 <b>Вот что я понял</b>", ""];

  if (draft.intents.length === 0) {
    lines.push("Ничего похожего на задачу не услышал. Скажи иначе?");
  }
  // Спринт, заведённый этой же репликой: следующая за ним задача без явного спринта
  // поедет именно туда, и карточка обязана показать это, а не «в спринт этой недели».
  // Ровно так же читает черновик исполнение — иначе подтверждали бы одно, а получали другое.
  let made: Extract<Intent, { kind: "create-sprint" }> | null = null;
  for (const [index, intent] of draft.intents.entries()) {
    lines.push(`${String(index + 1)}. ${intentLine(intent, context, made)}`);
    if (intent.kind === "create-sprint") {
      made = intent;
    }
  }

  if (draft.note.trim() !== "") {
    lines.push("", `<i>${escapeHtml(draft.note.trim())}</i>`);
  }
  lines.push(
    "",
    "Всё так? Жми «Применить». Если не так — просто скажи, что поправить.",
  );
  return lines.join("\n");
}

/** Отчёт: сухие цифры, затем разбор ментора. `facts: false` — только разбор, без цифр. */
export function renderReport(
  report: Report,
  options?: { readonly facts?: boolean },
): string {
  const blocks = [reportHeading(report)];

  if (options?.facts ?? true) {
    blocks.push(factsBlock(report));
  }
  if (report.mentorText.trim() !== "") {
    blocks.push(
      `<b>${escapeHtml(report.roleName)}</b>\n${escapeHtml(report.mentorText.trim())}`,
    );
  }
  return blocks.filter(nonEmpty).join("\n\n");
}

/** Всё, из чего собран день: выбранные задачи, события, напоминания и именинники. */
export interface DayPlan {
  readonly day: Day;
  /** Задачи с `plannedFor === day` — то, что выбрано явным кликом. */
  readonly tasks: readonly Task[];
  readonly events: readonly Task[];
  readonly reminders: readonly Task[];
  readonly birthdays: readonly Contact[];
  readonly projectNames: ReadonlyMap<string, string>;
}

/** Утренний список: что на сегодня, во сколько встречи, кого поздравить. */
export function renderTodayList(plan: DayPlan): string {
  const { day, tasks, events, reminders, birthdays, projectNames } = plan;
  const blocks = [`☀️ <b>${escapeHtml(dayLabelFull(day))}</b>`];

  // Напоминания идут в общем списке дня и первыми: это такие же дела, только с назначенным
  // днём. Отдельным блоком внизу они читались как справка, мимо которой можно пройти.
  const duties = unique([...reminders, ...tasks]);
  if (duties.length === 0) {
    blocks.push("На сегодня ты ничего не выбирал — день чистый лист.");
  } else {
    const rows = duties.map(function row(task) {
      return `${statusMark(task)} ${bell(task, day)}${escapeHtml(task.title)}${projectSuffix(task, projectNames)}`;
    });
    blocks.push(["<b>Задачи</b>", ...rows].join("\n"));
  }

  const eventRows = events.map(function row(task) {
    const at =
      task.eventTime === null ? "" : `${escapeHtml(task.eventTime)} — `;
    return `🗓 ${at}${escapeHtml(task.title)}`;
  });
  blocks.push(eventRows.join("\n"));

  const birthdayRows = birthdays.map(function row(contact) {
    const nick =
      contact.telegram === "" ? "" : ` (${escapeHtml(contact.telegram)})`;
    return `🎂 Сегодня днюха: ${escapeHtml(contact.name)}${nick}`;
  });
  blocks.push(birthdayRows.join("\n"));

  return blocks.filter(nonEmpty).join("\n\n");
}

/**
 * Вечерний пинок: задач на завтра не выбрано или их очевидно мало. Обращение по имени, а не
 * «братан вообще»: трекер личный, и читает его один человек — он же и назван.
 */
export function renderNudge(count: number, mention = ""): string {
  const who = mention === "" ? OWNER : escapeHtml(mention);
  const head =
    count === 0
      ? `${who}, ты не выбрал ни одной задачи на завтра.`
      : `${who}, на завтра у тебя всего ${plural(count, "задача", "задачи", "задач")}.`;
  return [
    head,
    "",
    "Пять минут сейчас — и утром не придётся решать, за что хвататься.",
  ].join("\n");
}

/** Что реально записалось после нажатия «Применить». */
export function renderApplied(lines: readonly string[]): string {
  if (lines.length === 0) {
    return "Готово, но записывать оказалось нечего.";
  }
  const rows = lines.map(function row(line) {
    return `• ${escapeHtml(line)}`;
  });
  return ["✅ <b>Записал</b>", ...rows].join("\n");
}

// ─── Примитивы разметки ────────────────────────────────────────────────────────

/**
 * Телеграм в режиме HTML разбирает ровно три символа. Экранируем только их: `"` и `'` внутри
 * текста ему безразличны, а лишнее экранирование пришлось бы читать глазами в самом сообщении.
 */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Лимит сообщения — 4096 символов после разбора сущностей; режем с запасом, потому что
 * `&amp;` в исходнике длиннее, чем итоговый «&».
 */
const MESSAGE_LIMIT = 3800;

/**
 * Режет длинный текст на куски по границам смысла: сначала пустая строка, затем перевод строки,
 * затем пробел. Разрез не должен попасть внутрь суррогатной пары (эмодзи превратится в мусор),
 * внутрь HTML-сущности или внутрь тега — иначе Телеграм отвергнет всё сообщение.
 */
export function splitMessage(
  text: string,
  limit: number = MESSAGE_LIMIT,
): string[] {
  if (text.length <= limit) {
    return [text];
  }

  const chunks: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const cut = cutPoint(rest, limit);
    chunks.push(rest.slice(0, cut.end));
    rest = rest.slice(cut.next);
  }
  if (rest !== "") {
    chunks.push(rest);
  }
  return chunks;
}

const SEPARATORS = ["\n\n", "\n", " "] as const;

interface Cut {
  /** Где заканчивается кусок. */
  readonly end: number;
  /** С какого места начинается следующий — разделитель в текст не попадает. */
  readonly next: number;
}

function cutPoint(text: string, limit: number): Cut {
  const window = text.slice(0, limit);
  for (const separator of SEPARATORS) {
    let at = window.lastIndexOf(separator);
    while (at > 0) {
      // Пробел встречается и внутри тега (`<a href="x y">`), поэтому даже «безопасный» на вид
      // разделитель проверяем тем же правилом, что и жёсткий разрез.
      if (safeEnd(text, at) === at) {
        return { end: at, next: at + separator.length };
      }
      at = window.lastIndexOf(separator, at - 1);
    }
  }
  const end = safeEnd(text, limit);
  return { end, next: end };
}

/** Максимальная длина HTML-сущности, дальше которой одинокий «&» искать бессмысленно. */
const ENTITY_MAX = 10;

function safeEnd(text: string, at: number): number {
  let end = at;

  const previous = text.charCodeAt(end - 1);
  if (previous >= 0xd800 && previous <= 0xdbff) {
    end -= 1;
  }

  const head = text.slice(0, end);
  const tagStart = head.lastIndexOf("<");
  if (tagStart !== -1 && tagStart > head.lastIndexOf(">")) {
    end = tagStart;
  }

  const beforeTag = text.slice(0, end);
  const entityStart = beforeTag.lastIndexOf("&");
  if (
    entityStart !== -1 &&
    entityStart > beforeTag.lastIndexOf(";") &&
    end - entityStart <= ENTITY_MAX
  ) {
    end = entityStart;
  }

  // Отступить дальше некуда — режем как есть, иначе цикл разрезания не сдвинется.
  return end <= 0 ? at : end;
}

// ─── Пункты карточки ───────────────────────────────────────────────────────────

function intentLine(
  intent: Intent,
  context: DraftContext,
  made: Extract<Intent, { kind: "create-sprint" }> | null,
): string {
  switch (intent.kind) {
    case "create-task": {
      const parts = [
        `➕ <b>${escapeHtml(intent.title)}</b> → ${escapeHtml(projectName(intent, context))}`,
      ];
      if (intent.intoCurrentSprint === true) {
        parts.push("в спринт этой недели");
      }
      if (intent.plannedFor !== undefined) {
        parts.push(`на ${dayWord(intent.plannedFor, context.today)}`);
      }
      if (intent.remindOn !== undefined) {
        parts.push(
          `напомню ${when(intent.remindOn, intent.remindTime, context)}`,
        );
      }
      if (intent.eventOn !== undefined) {
        parts.push(
          `событие ${when(intent.eventOn, intent.eventTime, context)}`,
        );
      }
      if (intent.log !== undefined && intent.log.trim() !== "") {
        parts.push(`в лог: «${escapeHtml(intent.log.trim())}»`);
      }
      return parts.join(", ");
    }
    case "complete-task": {
      const done = `✅ Закрываю <b>${escapeHtml(taskTitle(intent.taskId, context))}</b>`;
      return intent.log === undefined || intent.log.trim() === ""
        ? done
        : `${done} — «${escapeHtml(intent.log.trim())}»`;
    }
    case "kill-task": {
      return `✖ Убиваю <b>${escapeHtml(taskTitle(intent.taskId, context))}</b>`;
    }
    case "log-task": {
      const head = intent.start === true ? "▶ Беру в работу" : "✎ В лог";
      return `${head} <b>${escapeHtml(taskTitle(intent.taskId, context))}</b> — «${escapeHtml(intent.text)}»`;
    }
    case "plan-task": {
      return `📌 <b>${escapeHtml(taskTitle(intent.taskId, context))}</b> — на ${dayWord(intent.day, context.today)}`;
    }
    case "remind-task": {
      const at = when(intent.remindOn, intent.remindTime, context);
      return `⏰ Напомню про <b>${escapeHtml(taskTitle(intent.taskId, context))}</b> ${at}`;
    }
    case "event-task": {
      const at = when(intent.eventOn, intent.eventTime, context);
      return `🗓 <b>${escapeHtml(taskTitle(intent.taskId, context))}</b> — ${at}`;
    }
    case "create-sprint": {
      const title =
        intent.title === undefined || intent.title.trim() === ""
          ? ""
          : `«${escapeHtml(intent.title.trim())}» `;
      const span = `${dayLabel(intent.startsOn)} — ${dayLabel(intent.endsOn)}`;
      return `🏁 Новый спринт ${title}${span} → ${escapeHtml(projectName(intent, context))}`;
    }
    case "sprint-task": {
      const task = `<b>${escapeHtml(taskTitle(intent.taskId, context))}</b>`;
      // Спринт не назван — его выберет исполнение (идущий у проекта задачи, либо заведёт
      // новый). Обещать конкретный отрезок здесь было бы враньём: проекта задачи карточка
      // не знает, а угадывать за неё — ровно тот случай, когда карточка перестаёт быть
      // тем, что человек подтверждает.
      if (intent.sprintId === undefined) {
        if (made === null) {
          return `🏁 ${task} — в спринт этой недели`;
        }
        const fresh =
          made.title === undefined || made.title.trim() === ""
            ? `спринт ${dayLabel(made.startsOn)} — ${dayLabel(made.endsOn)}`
            : `спринт «${escapeHtml(made.title.trim())}»`;
        // Спринт живёт внутри проекта, поэтому задача переезжает вместе с ним. Если проект
        // спринта назван, говорим это вслух: задача может лежать в другом, и «пропала из
        // своего проекта» — худшее, что человек может обнаружить после подтверждения.
        const where = projectOf(made, context);
        const move = where === null ? "" : ` (проект → ${escapeHtml(where)})`;
        return `🏁 ${task} — в новый ${fresh}${move}`;
      }
      const sprint =
        context.sprintTitles.get(intent.sprintId) ??
        `спринт ${intent.sprintId}`;
      return `🏁 ${task} — в ${escapeHtml(sprint)}`;
    }
    case "journal": {
      return `📓 В дневник: «${escapeHtml(intent.text)}»`;
    }
  }
}

/** Имя проекта спринта, если оно вообще известно карточке. */
function projectOf(
  intent: Extract<Intent, { kind: "create-sprint" }>,
  context: DraftContext,
): string | null {
  if (intent.projectId !== undefined) {
    return context.projectNames.get(intent.projectId) ?? null;
  }
  const named = intent.projectName?.trim() ?? "";
  return named === "" ? null : named;
}

function projectName(
  intent: Extract<Intent, { kind: "create-task" | "create-sprint" }>,
  context: DraftContext,
): string {
  const known =
    intent.projectId === undefined
      ? undefined
      : context.projectNames.get(intent.projectId);
  return known ?? intent.projectName ?? MISC_PROJECT;
}

function taskTitle(taskId: string, context: DraftContext): string {
  return context.taskTitles.get(taskId) ?? `задача ${taskId}`;
}

function when(
  day: Day,
  time: string | undefined,
  context: DraftContext,
): string {
  const word = dayWord(day, context.today);
  return time === undefined ? word : `${word} в ${time}`;
}

/** «сегодня» и «завтра» читаются быстрее даты — а дальше уже нужна собственно дата. */
function dayWord(day: Day, today: Day): string {
  if (day === today) {
    return "сегодня";
  }
  if (day === addDays(today, 1)) {
    return "завтра";
  }
  if (day === addDays(today, -1)) {
    return "вчера";
  }
  return dayLabel(day);
}

// ─── Части отчёта ──────────────────────────────────────────────────────────────

function reportHeading(report: Report): string {
  switch (report.kind) {
    case "morning": {
      return `☀️ <b>Утро — ${escapeHtml(dayLabelFull(report.day))}</b>`;
    }
    case "evening": {
      return `🌙 <b>Как прошёл день — ${escapeHtml(dayLabelFull(report.day))}</b>`;
    }
    case "weekly": {
      return `🧭 <b>Неделя ${escapeHtml(weekLabel(report.day))}</b>`;
    }
    case "monthly": {
      return `📅 <b>Месяц — ${escapeHtml(monthLabel(report.day))}</b>`;
    }
  }
}

function factsBlock(report: Report): string {
  const f = report.facts;
  // «Сделано» — все закрытия за период, а «в плане» — только взятое заранее, и одно в другое
  // не вложено: закрыть можно и то, чего в плане не было. С подписями «план · сделано» строка
  // «план 2 · сделано 1 · осталось 2» читалась как ошибка счёта, поэтому подписи разведены.
  const counters = [
    `в плане ${String(f.planned)}`,
    `закрыто ${String(f.done)}`,
    `убито ${String(f.killed)}`,
    `из плана осталось ${String(f.carried)}`,
  ].join(" · ");

  const parts = [`<b>План/факт</b>\n${counters}`];
  parts.push(bullets("✅ Сделано", f.doneTitles));
  parts.push(bullets("◻️ Не закрыто", f.openTitles));
  parts.push(bullets("✖ Убито", f.killedTitles));
  parts.push(bullets("🗓 События", f.events));
  parts.push(bullets("⏰ Напоминания", f.reminders));
  parts.push(bullets("🎂 Днюхи", f.birthdays));
  if (f.emptyPlan) {
    parts.push(`⚠️ ${EMPTY_PLAN[report.kind]}`);
  }
  return parts.filter(nonEmpty).join("\n\n");
}

/**
 * `emptyPlan` в каждом отчёте про свой отрезок: утренний — про сегодняшний день, вечерний —
 * про прожитый, недельный — про спринты недели. Одна формулировка на всех врала бы в двух
 * случаях из трёх.
 */
const EMPTY_PLAN: Record<Report["kind"], string> = {
  morning: "На сегодня задачи не выбраны.",
  evening: "На этот день задачи не выбирались.",
  weekly: "Спринты на эту неделю не собирались.",
  monthly: "За этот месяц ничего не планировалось.",
};

function bullets(title: string, items: readonly string[]): string {
  if (items.length === 0) {
    return "";
  }
  const rows = items.map(function row(item) {
    return `• ${escapeHtml(item)}`;
  });
  return [`<b>${title}</b>`, ...rows].join("\n");
}

/** Пометка напоминания в списке дня: колокол и время, если оно назначено. */
function bell(task: Task, day: Day): string {
  if (task.remindOn !== day) {
    return "";
  }
  return task.remindTime === null
    ? "⏰ "
    : `⏰ ${escapeHtml(task.remindTime)} — `;
}

/** Задача может быть и выбрана на день, и напоминанием — в списке она одна. */
function unique(tasks: readonly Task[]): Task[] {
  const seen = new Set<string>();
  return tasks.filter(function first(task) {
    if (seen.has(task.id)) {
      return false;
    }
    seen.add(task.id);
    return true;
  });
}

function statusMark(task: Task): string {
  switch (task.status) {
    case "done": {
      return "✅";
    }
    case "killed": {
      return "✖";
    }
    case "doing": {
      return "▶";
    }
    case "backlog": {
      return "▫️";
    }
  }
}

function projectSuffix(
  task: Task,
  projectNames: ReadonlyMap<string, string>,
): string {
  const name = projectNames.get(task.projectId);
  return name === undefined ? "" : ` <i>— ${escapeHtml(name)}</i>`;
}

function plural(count: number, one: string, few: string, many: string): string {
  const tail = count % 100;
  const last = count % 10;
  if (tail >= 11 && tail <= 14) {
    return `${String(count)} ${many}`;
  }
  if (last === 1) {
    return `${String(count)} ${one}`;
  }
  if (last >= 2 && last <= 4) {
    return `${String(count)} ${few}`;
  }
  return `${String(count)} ${many}`;
}

function nonEmpty(block: string): boolean {
  return block !== "";
}
