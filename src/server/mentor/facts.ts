import type { ReportFacts, Task } from "#src/domain/model.ts";
import { dayLabel } from "#src/domain/time.ts";

// План/факт — сухая часть отчёта. Считается здесь, кодом, и никогда моделью: цифры в отчёте
// должны быть точными, а модель ошибается в арифметике ровно тогда, когда это заметнее всего.
//
// Все три функции чистые: на вход приходят уже загруженные задачи, на выход — `ReportFacts`.
// Обращений к БД тут нет намеренно — так правила плана проверяются юнит-тестами целиком.

/** Имена проектов по id: задача в списке отчёта читается вместе с проектом, к которому она. */
export type ProjectNames = ReadonlyMap<string, string>;

export interface MorningInput {
  /** Задачи, выбранные на сегодня явным кликом (`plannedFor`). */
  readonly planned: readonly Task[];
  /** События сегодняшнего дня: попадают в план автоматически, это единственное исключение. */
  readonly events: readonly Task[];
  /** Напоминания, наступившие сегодня. Это пинки, а не работа — в счёт плана не идут. */
  readonly reminders: readonly Task[];
  /** Готовые строки «Имя Фамилия (@ник)» из CRM. */
  readonly birthdays: readonly string[];
  readonly projects?: ProjectNames;
}

export function morningFacts(input: MorningInput): ReportFacts {
  const { projects } = input;
  const plan = unique([...input.planned, ...input.events]);
  const done = plan.filter(isDone);
  const killed = plan.filter(isKilled);

  return {
    planned: plan.length,
    done: done.length,
    killed: killed.length,
    // Утром переносить ещё нечего: день не прожит, и `carried` соврал бы размером плана.
    carried: 0,
    doneTitles: titles(done, projects),
    openTitles: titles(plan.filter(isOpen), projects),
    killedTitles: titles(killed, projects),
    events: input.events.map((task) => eventLine(task, false)),
    reminders: input.reminders.map((task) => reminderLine(task)),
    birthdays: [...input.birthdays],
    // «Ничего не выбрано» — про явный клик: события приходят сами и выбором не считаются.
    emptyPlan: input.planned.length === 0,
  };
}

export interface EveningInput {
  readonly planned: readonly Task[];
  readonly events: readonly Task[];
  /**
   * Закрытые и убитые за день — включая те, которых в плане не было: «сделал по дороге» тоже
   * галочка, и не показать её было бы враньём в пользу плохой статистики.
   */
  readonly closed: readonly Task[];
  readonly projects?: ProjectNames;
}

export function eveningFacts(input: EveningInput): ReportFacts {
  const { projects } = input;
  const plan = unique([...input.planned, ...input.events]);
  const closed = unique(input.closed);
  const done = closed.filter(isDone);
  const killed = closed.filter(isKilled);
  const open = plan.filter(isOpen);

  return {
    planned: plan.length,
    done: done.length,
    killed: killed.length,
    carried: open.length,
    doneTitles: titles(done, projects),
    openTitles: titles(open, projects),
    killedTitles: titles(killed, projects),
    events: input.events.map((task) => eventLine(task, false)),
    reminders: [],
    birthdays: [],
    emptyPlan: input.planned.length === 0,
  };
}

/** Период, план которого задан спринтами: у недели и месяца вход устроен одинаково. */
export interface PeriodInput {
  /** План периода — задачи спринтов, попавших в него: попала в спринт, значит взята. */
  readonly sprintTasks: readonly Task[];
  readonly closed: readonly Task[];
  readonly events: readonly Task[];
  readonly projects?: ProjectNames;
}

export function weeklyFacts(input: PeriodInput): ReportFacts {
  return periodFacts(input);
}

/**
 * Месяц считается ровно как неделя — меняется только отрезок, за который собран вход.
 * Отдельное имя нужно на месте вызова: в `report.ts` видно, какой отчёт собирается.
 */
export function monthlyFacts(input: PeriodInput): ReportFacts {
  return periodFacts(input);
}

function periodFacts(input: PeriodInput): ReportFacts {
  const { projects } = input;
  const plan = unique(input.sprintTasks);
  const closed = unique(input.closed);
  const done = closed.filter(isDone);
  const killed = closed.filter(isKilled);
  // Незакрытое в конце периода никуда не переезжает и ничем не помечается — это просто цифра.
  const open = plan.filter(isOpen);

  return {
    planned: plan.length,
    done: done.length,
    killed: killed.length,
    carried: open.length,
    doneTitles: titles(done, projects),
    openTitles: titles(open, projects),
    killedTitles: titles(killed, projects),
    events: input.events.map((task) => eventLine(task, true)),
    reminders: [],
    birthdays: [],
    emptyPlan: plan.length === 0,
  };
}

// ─── Общие примитивы ───────────────────────────────────────────────────────────

function isOpen(task: Task): boolean {
  return task.status === "backlog" || task.status === "doing";
}

function isDone(task: Task): boolean {
  return task.status === "done";
}

function isKilled(task: Task): boolean {
  return task.status === "killed";
}

/** Одна задача может прийти и как планируемая, и как событие — в отчёте она должна быть одна. */
function unique(tasks: readonly Task[]): Task[] {
  const seen = new Set<string>();
  const kept: Task[] = [];
  for (const task of tasks) {
    if (!seen.has(task.id)) {
      seen.add(task.id);
      kept.push(task);
    }
  }
  return kept;
}

function titles(
  tasks: readonly Task[],
  projects: ProjectNames | undefined,
): string[] {
  return tasks.map((task) => {
    const project = projects?.get(task.projectId) ?? "";
    return project === "" ? task.title : `${task.title} · ${project}`;
  });
}

/** «14:00 — Созвон с Лёшей». Время у события может отсутствовать: тогда остаётся заголовок. */
function eventLine(task: Task, withDay: boolean): string {
  const { eventOn, eventTime } = task;
  const when = [
    withDay && eventOn !== null ? dayLabel(eventOn) : "",
    eventTime ?? "",
  ]
    .filter((part) => part !== "")
    .join(" ");
  return when === "" ? task.title : `${when} — ${task.title}`;
}

function reminderLine(task: Task): string {
  const { remindTime } = task;
  return remindTime === null ? task.title : `${remindTime} — ${task.title}`;
}
