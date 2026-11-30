import type {
  Contact,
  Day,
  Report,
  ReportFacts,
  ReportKind,
  Task,
  TaskLog,
} from "#src/domain/model.ts";
import {
  addDays,
  instantOf,
  monthDay,
  monthEnd,
  monthStart,
  moscowDay,
  weekEnd,
  weekStart,
  withinDays,
} from "#src/domain/time.ts";
import { store } from "#src/server/db.ts";
import { agentEnabled, runAgent } from "#src/server/llm/agent.ts";

import { ownerMaterials, projectMaterials } from "./context.ts";
import {
  eveningFacts,
  monthlyFacts,
  morningFacts,
  type PeriodInput,
  type ProjectNames,
  weeklyFacts,
} from "./facts.ts";
import {
  eveningPrompt,
  type LogLine,
  type MentorContext,
  monthlyPrompt,
  morningPrompt,
  weeklyPrompt,
} from "./prompt.ts";
import { pickRole } from "./roles.ts";
import { promptTexts } from "./text.ts";

// Сборка отчёта: данные → план/факт кодом → разбор агентом → запись в БД.
//
// Разбор пишет АГЕНТ (`llm/agent.ts`), а не одиночный запрос: материалы раскладываются
// файлами, в задании лежат только ссылки на них, и агент сам решает, что открывать. Прямой
// запрос остался за разбором речи — там вход маленький, а холодный старт процесса на каждую
// голосовуху был бы заметен.
//
// Разбор ментора здесь необязателен. Если агент не сконфигурирован, молчит или отвечает
// ошибкой, отчёт всё равно собирается, сохраняется и уходит человеку: план/факт — это то, ради
// чего он в 08:00 открывает телефон, и терять его из-за чужого 503 нельзя.

export async function buildReport(kind: ReportKind, day: Day): Promise<Report> {
  const [projects, tasks] = await Promise.all([
    store.projects(),
    store.tasks(),
  ]);
  const projectNames: ProjectNames = new Map(
    projects.map((p) => [p.id, p.name]),
  );
  const taskTitles = new Map(tasks.map((t) => [t.id, t.title]));

  const material = await gather(kind, day, tasks, projectNames, taskTitles);
  const role = await pickRole();
  const mentorText =
    role === null
      ? ""
      : await mentorNote(kind, {
          persona: role.persona,
          texts: await promptTexts(),
          day: reportDay(kind, day),
          facts: material.facts,
          logs: material.logs,
          journal: material.journal,
          // Про владельца — всегда, про проекты — только про затронутые. Первое объясняет
          // человека и от периода не зависит, второе объясняет задачу и зависит.
          context: [
            ...(await ownerMaterials()),
            ...(await projectMaterials(material.projectIds)),
          ],
        });

  return store.saveReport(
    kind,
    reportDay(kind, day),
    role?.name ?? "",
    material.facts,
    mentorText,
  );
}

/**
 * Отчёт за период подписывается его началом: недельный — понедельником, месячный — первым
 * числом. Так `(kind, day)` остаётся однозначным ключом и отчёт легко найти по дате.
 */
function reportDay(kind: ReportKind, day: Day): Day {
  if (kind === "weekly") {
    return weekStart(day);
  }
  if (kind === "monthly") {
    return monthStart(day);
  }
  return day;
}

// ─── Материал отчёта ───────────────────────────────────────────────────────────

interface Material {
  readonly facts: ReportFacts;
  readonly logs: readonly LogLine[];
  readonly journal: readonly string[];
  /**
   * Проекты, которых отчёт касается. Контекст подмешиваем только по ним: материалы проекта,
   * о котором в этом периоде не было ни строчки, в разборе только шумели бы.
   *
   * Считается из самих задач, а не разбором строк `facts.*Titles`: там проект приклеен к
   * названию через « · », и задача с таким разделителем внутри названия ломала бы разбор,
   * а две одноимённые задачи в разных проектах были бы неразличимы.
   */
  readonly projectIds: readonly string[];
}

/** Проекты набора задач, без повторов. */
function projectsOf(...groups: readonly (readonly Task[])[]): string[] {
  return [...new Set(groups.flat().map((task) => task.projectId))];
}

function gather(
  kind: ReportKind,
  day: Day,
  tasks: readonly Task[],
  projects: ProjectNames,
  taskTitles: ReadonlyMap<string, string>,
): Promise<Material> {
  switch (kind) {
    case "morning": {
      return morningMaterial(day, projects, taskTitles);
    }
    case "evening": {
      return eveningMaterial(day, projects, taskTitles);
    }
    case "weekly": {
      return weeklyMaterial(day, tasks, projects, taskTitles);
    }
    case "monthly": {
      return monthlyMaterial(day, tasks, projects, taskTitles);
    }
  }
}

/** Утро смотрит вперёд на сегодня, а контекст берёт из вчерашнего дня — другого ещё нет. */
async function morningMaterial(
  day: Day,
  projects: ProjectNames,
  taskTitles: ReadonlyMap<string, string>,
): Promise<Material> {
  const yesterday = addDays(day, -1);
  const [planned, events, reminders, contacts, logs, journal] =
    await Promise.all([
      store.plannedFor(day),
      store.eventsOn(day),
      store.remindersOn(day),
      store.birthdaysOn(monthDay(day)),
      store.logsBetween(instantOf(yesterday), instantOf(day)),
      store.journalOn(yesterday),
    ]);

  return {
    facts: morningFacts({
      planned,
      events,
      reminders,
      birthdays: contacts.map(birthdayLine),
      projects,
    }),
    logs: logLines(logs, taskTitles),
    journal: journal.map((entry) => entry.text),
    projectIds: projectsOf(planned, events, reminders),
  };
}

async function eveningMaterial(
  day: Day,
  projects: ProjectNames,
  taskTitles: ReadonlyMap<string, string>,
): Promise<Material> {
  const from = instantOf(day);
  const to = instantOf(addDays(day, 1));
  const [planned, events, closed, logs, journal] = await Promise.all([
    store.plannedFor(day),
    store.eventsOn(day),
    store.closedBetween(from, to),
    store.logsBetween(from, to),
    store.journalOn(day),
  ]);

  return {
    facts: eveningFacts({ planned, events, closed, projects }),
    logs: logLines(logs, taskTitles),
    journal: journal.map((entry) => entry.text),
    projectIds: projectsOf(planned, events, closed),
  };
}

async function weeklyMaterial(
  day: Day,
  tasks: readonly Task[],
  projects: ProjectNames,
  taskTitles: ReadonlyMap<string, string>,
): Promise<Material> {
  const period = await periodMaterial(
    weekStart(day),
    weekEnd(day),
    tasks,
    projects,
    taskTitles,
  );
  return { ...period, facts: weeklyFacts(period.input) };
}

/**
 * Месяц смотрит тем же способом, что и неделя, но на другом масштабе: недельные колебания
 * усредняются, и видно направление — что двигалось весь месяц, а что тихо исчезло.
 */
async function monthlyMaterial(
  day: Day,
  tasks: readonly Task[],
  projects: ProjectNames,
  taskTitles: ReadonlyMap<string, string>,
): Promise<Material> {
  const period = await periodMaterial(
    monthStart(day),
    monthEnd(day),
    tasks,
    projects,
    taskTitles,
  );
  return { ...period, facts: monthlyFacts(period.input) };
}

/**
 * Общий сбор за отрезок `[from, to]`. План периода — содержимое спринтов, которые в него
 * попадают: попала задача в спринт, значит взята. Считать план/факт остаётся вызывающему —
 * он же знает, какой это отчёт.
 */
async function periodMaterial(
  from: Day,
  to: Day,
  tasks: readonly Task[],
  projects: ProjectNames,
  taskTitles: ReadonlyMap<string, string>,
): Promise<Omit<Material, "facts"> & { input: PeriodInput }> {
  // Правая граница отрезка — начало следующих суток: `closedBetween` полуинтервален,
  // иначе всё закрытое в последний день периода в отчёт бы не попало.
  const after = instantOf(addDays(to, 1));
  const [sprints, closed, logs, journal] = await Promise.all([
    store.sprints(),
    store.closedBetween(instantOf(from), after),
    store.logsBetween(instantOf(from), after),
    store.journalBetween(from, to),
  ]);

  const within = new Set(
    sprints
      .filter((s) => s.startsOn <= to && s.endsOn >= from)
      .map((s) => s.id),
  );
  const sprintTasks = tasks.filter(
    (t) => t.sprintId !== null && within.has(t.sprintId),
  );
  const events = tasks.filter(
    (t) => t.eventOn !== null && withinDays(t.eventOn, from, to),
  );

  return {
    input: { sprintTasks, closed, events, projects },
    logs: logLines(logs, taskTitles),
    journal: journal.map((entry) => `${entry.day}: ${entry.text}`),
    projectIds: projectsOf(sprintTasks, closed, events),
  };
}

// ─── Разбор ментора ────────────────────────────────────────────────────────────

async function mentorNote(
  kind: ReportKind,
  context: MentorContext,
): Promise<string> {
  if (!agentEnabled()) {
    return "";
  }
  const prompt = promptFor(kind, context);
  const reply = await runAgent({
    system: prompt.system,
    task: prompt.task,
    sources: prompt.materials,
  });
  if (!reply.ok) {
    console.warn(`разбор ментора не получен: ${reply.error}`);
    return "";
  }
  return reply.value.trim();
}

function promptFor(kind: ReportKind, context: MentorContext) {
  switch (kind) {
    case "morning": {
      return morningPrompt(context);
    }
    case "evening": {
      return eveningPrompt(context);
    }
    case "weekly": {
      return weeklyPrompt(context);
    }
    case "monthly": {
      return monthlyPrompt(context);
    }
  }
}

// ─── Мелочи ────────────────────────────────────────────────────────────────────

function logLines(
  logs: readonly TaskLog[],
  taskTitles: ReadonlyMap<string, string>,
): LogLine[] {
  return logs.map((log) => ({
    day: moscowDay(new Date(log.at)),
    title: taskTitles.get(log.taskId) ?? "задача",
    text: log.text,
  }));
}

/** «Иван Петров (@vanya)» — как просил ФЗ: имя, фамилия и ник в Телеграме. */
function birthdayLine(contact: Contact): string {
  const nick = contact.telegram.trim();
  if (nick === "") {
    return contact.name;
  }
  return `${contact.name} (${nick.startsWith("@") ? nick : `@${nick}`})`;
}
