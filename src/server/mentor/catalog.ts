import type {
  Day,
  Project,
  Sprint,
  Task,
  TaskStatus,
} from "#src/domain/model.ts";
import { addDays, dayLabel, instantOf, withinDays } from "#src/domain/time.ts";
import { store } from "#src/server/db.ts";

// Снимок состояния трекера для промпта разбора речи: во что модель может целиться, когда
// человек говорит «закрыл письмо Ване» или «это по нетворкингу».
//
// Формат — плотный текст, а не JSON: у JSON половина токенов уходит на кавычки и скобки,
// а модель одинаково хорошо читает строки вида `id · заголовок · проект · статус`.
//
// Множества `taskIds`/`projectIds` — это то же состояние, но пригодное для проверки: модель
// иногда придумывает правдоподобный идентификатор, и такое намерение надо отбросить до того,
// как оно доедет до БД.

export interface Catalog {
  readonly text: string;
  readonly taskIds: ReadonlySet<string>;
  readonly projectIds: ReadonlySet<string>;
  readonly sprintIds: ReadonlySet<string>;
}

export async function catalog(day: Day): Promise<Catalog> {
  const [projects, sprints, tasks, closedToday] = await Promise.all([
    store.projects(),
    store.sprints(),
    store.openTasks(),
    // Закрытые сегодня нужны не для действий, а чтобы модель их узнавала. Без этого блока
    // вечерний рассказ «зато лендинг добил» заводил ВТОРУЮ задачу «добить лендинг»: утреннее
    // закрытие уже убрало её из списка открытых, и для модели дела будто не было.
    store.closedBetween(instantOf(day), instantOf(addDays(day, 1))),
  ]);

  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  const sprintNames = new Map(sprints.map((s) => [s.id, sprintLabel(s)]));
  // Прошедшие спринты в каталог не идут: класть в них задачу голосом бессмысленно, а лишние
  // строки с чужими id только увеличивают шанс промаха. Идущие и будущие — идут оба, иначе
  // «положи это в спринт следующей недели» было бы не выразить.
  const live = sprints.filter((s) => s.endsOn >= day);

  const text = [
    projectBlock(projects),
    sprintBlock(live, day, projectNames),
    taskBlock(tasks, projectNames, sprintNames),
    closedBlock(closedToday, projectNames),
  ].join("\n\n");

  return {
    text,
    // В допустимые id закрытые сегодня НЕ входят: закрывать и планировать их нечего, а
    // случайная ссылка на них — признак того, что модель промахнулась.
    taskIds: new Set(tasks.map((t) => t.id)),
    projectIds: new Set(projects.map((p) => p.id)),
    sprintIds: new Set(live.map((s) => s.id)),
  };
}

// ─── Блоки ─────────────────────────────────────────────────────────────────────

/**
 * Заметка проекта идёт в каталог вместе с именем: по правилу 3 модель определяет проект
 * «по смыслу», а по одному имени смысл угадывается плохо — «Гироскоп» не говорит ни о чём,
 * «Гироскоп — продукт про внимание» говорит. Не режем: что человек написал, то модель и видит.
 */
function projectBlock(projects: readonly Project[]): string {
  if (projects.length === 0) {
    return "ПРОЕКТЫ\n(проектов ещё нет)";
  }
  const lines = projects.map((p) => {
    const note = shortNote(p.note);
    return `${p.id} · ${p.name}${note}${p.archived ? " · архив" : ""}`;
  });
  return `ПРОЕКТЫ (id · имя · о чём)\n${lines.join("\n")}`;
}

/**
 * Схлопывание пробелов — форматирование, а не обрезка: строка проекта в каталоге одна, и
 * перенос внутри заметки сломал бы разбор каталога по строкам.
 */
function shortNote(note: string): string {
  const text = note.trim().replaceAll(/\s+/gu, " ");
  return text === "" ? "" : ` · ${text}`;
}

/**
 * Спринты с идентификаторами: голосом можно не только положить задачу в спринт, но и завести
 * новый, поэтому модель обязана уметь на них СОСЛАТЬСЯ. Без id она могла бы только назвать
 * спринт словами, а два спринта с одинаковым заголовком в разных проектах — обычное дело.
 *
 * Пометка «идёт» отделяет текущий от будущих: «на эту неделю» и «на следующую» звучат почти
 * одинаково, и решать это сравнением дат должен код, а не модель.
 */
function sprintBlock(
  live: readonly Sprint[],
  day: Day,
  projectNames: ReadonlyMap<string, string>,
): string {
  if (live.length === 0) {
    return "СПРИНТЫ\n(спринтов нет — ни идущих, ни будущих)";
  }
  const lines = live.map((s) => {
    const project = projectNames.get(s.projectId) ?? s.projectId;
    const mark = withinDays(day, s.startsOn, s.endsOn) ? " · идёт" : "";
    return `${s.id} · ${project}: ${sprintLabel(s)}${mark}`;
  });
  return `СПРИНТЫ (id · проект: заголовок и даты)\n${lines.join("\n")}`;
}

function taskBlock(
  tasks: readonly Task[],
  projectNames: ReadonlyMap<string, string>,
  sprintNames: ReadonlyMap<string, string>,
): string {
  if (tasks.length === 0) {
    return "ОТКРЫТЫЕ ЗАДАЧИ\n(открытых задач нет)";
  }
  const lines = tasks.map((task) => {
    const project = projectNames.get(task.projectId) ?? task.projectId;
    const head = `${task.id} · ${task.title} · ${project} · ${STATUS_LABEL[task.status]}`;
    return `${head}${taskMarks(task, sprintNames)}`;
  });
  return `ОТКРЫТЫЕ ЗАДАЧИ (id · заголовок · проект · статус)\n${lines.join("\n")}`;
}

/**
 * Уже закрытые сегодня. Только заголовки, без id: это справка «дело уже учтено», а не мишень
 * для намерений, и id тут только провоцировал бы модель сослаться на закрытое.
 */
function closedBlock(
  closed: readonly Task[],
  projectNames: ReadonlyMap<string, string>,
): string {
  if (closed.length === 0) {
    return "ЗАКРЫТО СЕГОДНЯ\n(сегодня ничего не закрывали)";
  }
  const lines = closed.map((task) => {
    const project = projectNames.get(task.projectId) ?? task.projectId;
    return `${task.title} · ${project} · ${STATUS_LABEL[task.status]}`;
  });
  return `ЗАКРЫТО СЕГОДНЯ (заводить их заново не нужно)\n${lines.join("\n")}`;
}

/** Хвост строки задачи: то, что уже проставлено, — чтобы модель не назначала это повторно. */
function taskMarks(
  task: Task,
  sprintNames: ReadonlyMap<string, string>,
): string {
  const marks: string[] = [];
  const { sprintId, plannedFor, remindOn, eventOn } = task;
  if (sprintId !== null) {
    marks.push(`спринт ${sprintNames.get(sprintId) ?? sprintId}`);
  }
  if (plannedFor !== null) {
    marks.push(`на ${plannedFor}`);
  }
  if (remindOn !== null) {
    marks.push(`напоминание ${remindOn}${suffix(task.remindTime)}`);
  }
  if (eventOn !== null) {
    marks.push(`событие ${eventOn}${suffix(task.eventTime)}`);
  }
  return marks.length === 0 ? "" : ` · ${marks.join(" · ")}`;
}

function suffix(time: string | null): string {
  return time === null ? "" : ` ${time}`;
}

function sprintLabel(sprint: Sprint): string {
  const dates = `${dayLabel(sprint.startsOn)} — ${dayLabel(sprint.endsOn)}`;
  return sprint.title === "" ? dates : `«${sprint.title}» ${dates}`;
}

const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "бэклог",
  doing: "в работе",
  done: "сделана",
  killed: "убита",
};
