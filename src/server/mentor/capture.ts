import * as v from "valibot";

import type {
  Capture,
  Day,
  Draft,
  Instant,
  Intent,
  Source,
  Sprint,
  Task,
} from "#src/domain/model.ts";
import { IntentSchema } from "#src/domain/model.ts";
import {
  addDays,
  dayLabel,
  dayLabelFull,
  moscowDay,
  weekEnd,
  weekLabel,
  weekStart,
} from "#src/domain/time.ts";
import { store } from "#src/server/db.ts";
import { askJson } from "#src/server/llm/provider.ts";
import { err, errorText, ok, type Result } from "#src/server/result.ts";
import { MISC_PROJECT, miscProject } from "#src/server/seed.ts";

import { catalog, type Catalog } from "./catalog.ts";
import { ownerBlock } from "./context.ts";
import { promptTexts } from "./text.ts";

// Разбор речи в намерения и их исполнение. Две половины одного сценария: модель понимает,
// человек подтверждает карточку, и только тогда мы трогаем БД — поэтому разбор (`draftFromText`)
// и применение (`applyDraft`) разнесены и между ними лежит подтверждение.

/**
 * Разбирает расшифровку в черновик. `previous` — уже показанная карточка: тогда это не новая
 * речь, а правка к ней, и модель возвращает исправленный черновик целиком (частичный патч
 * пришлось бы сливать вручную, а модель путается в том, что именно она меняла).
 */
export async function draftFromText(
  text: string,
  previous?: Capture | null,
): Promise<Result<Draft>> {
  const speech = text.trim();
  if (speech === "") {
    return err("пустая расшифровка");
  }

  const today = moscowDay();
  const [state, owner, texts] = await Promise.all([
    catalog(today),
    ownerBlock(),
    promptTexts(),
  ]);

  const reply = await askJson({
    system: texts["capture.rules"],
    user: captureUser(speech, today, state, previous ?? null, owner),
    // Разбор — работа на точность, а не на глубину: намерения либо есть в речи, либо нет.
    // Низкое усилие держит ответ коротким и снижает число вольных пересказов заголовков.
    // Потолок ответа не задаём: длинная голосовуха даёт длинный список намерений, и обрезка
    // здесь стоила бы человеку молча потерянной задачи.
    effort: "low",
  });
  if (!reply.ok) {
    // Провайдер — улучшение разбора, а не единственное хранилище входа. При отказе нельзя
    // просить повторить длинную диктовку: сохраняем её одной подтверждаемой задачей.
    console.warn(
      "LLM недоступна: исходный текст сохранён безопасным черновиком",
    );
    return ok(fallbackDraft(speech, previous ?? null));
  }

  return sifted(reply.value, state);
}

const FALLBACK_TITLE_LIMIT = 400;

/**
 * Один черновик без проекта намеренно уходит через обычный `targetProject` в «Разное».
 * Длинный текст не помещается в заголовок домена — тогда полная версия остаётся в логе задачи.
 */
function fallbackDraft(speech: string, previous: Capture | null): Draft {
  const source =
    previous === null ? speech : `${previous.transcript}\n\nПравка: ${speech}`;
  const shortened = source.length > FALLBACK_TITLE_LIMIT;
  const title = shortened
    ? `${source.slice(0, FALLBACK_TITLE_LIMIT - 1)}…`
    : source;
  return {
    intents: [
      {
        kind: "create-task",
        title,
        ...(shortened ? { log: `Исходный текст:\n${source}` } : {}),
      },
    ],
    note:
      "ИИ сейчас недоступен — исходный текст сохранён одной задачей в «Разное». " +
      "Проверь карточку перед применением.",
  };
}

/**
 * Сколько живёт неподтверждённая карточка как контекст следующей реплики. Правку («нет, это в
 * другой проект») человек говорит сразу, в пределах разговора.
 */
const CONTEXT_WINDOW_MS = 15 * 60 * 1000;

/**
 * Карточка, к которой относится следующая реплика, — или `null`, если её нет. Забытую карточку
 * не возвращаем, а закрываем: иначе она молча превращает КАЖДУЮ следующую диктовку в правку
 * себя. На живом прогоне это выглядело так — забытая полчаса назад карточка заставила модель
 * подменить новую задачу задачей из старого черновика.
 */
export async function contextCapture(): Promise<Capture | null> {
  const pending = await store.pendingCapture();
  if (pending === null) {
    return null;
  }
  const age = Date.now() - Date.parse(pending.at);
  if (age <= CONTEXT_WINDOW_MS) {
    return pending;
  }
  await store.updateCapture(pending.id, { status: "cancelled" });
  return null;
}

/**
 * Разбирает ответ модели намерение за намерением, а не целиком. Одна кривая строчка из пяти
 * не должна уносить остальные четыре: человек надиктовал поток дел, и потерять его целиком
 * из-за одного пропущенного поля — худший возможный исход. Негодные намерения не молчат, а
 * попадают в `note`, который человек видит на карточке.
 */
function sifted(reply: unknown, state: Catalog): Result<Draft> {
  const envelope = v.safeParse(EnvelopeSchema, reply);
  if (!envelope.success) {
    const issues = envelope.issues.map((issue) => issue.message).join("; ");
    return err(`модель ответила не по схеме: ${issues}`);
  }

  const intents: Intent[] = [];
  const broken: string[] = [];
  for (const raw of envelope.output.intents) {
    const intent = v.safeParse(IntentSchema, raw);
    if (intent.success) {
      intents.push(intent.output);
    } else {
      broken.push(intent.issues.at(0)?.message ?? "неизвестное нарушение");
    }
  }

  const note =
    broken.length === 0
      ? envelope.output.note
      : [envelope.output.note, `не разобрал: ${broken.join("; ")}`]
          .filter((part) => part.trim() !== "")
          .join(". ");

  return ok(plausible({ intents, note }, state));
}

/** Оболочка ответа. Намерения принимаем как есть и проверяем поштучно — см. `sifted`. */
const EnvelopeSchema = v.object({
  intents: v.array(v.unknown()),
  note: v.optional(v.string(), ""),
});

/**
 * Исполняет подтверждённый черновик и возвращает строки для карточки-ответа. Отказ по одному
 * намерению не отменяет остальные: человек надиктовал пять дел, и потерять четыре из-за одной
 * пропавшей задачи — худшее, что система может сделать.
 */
export async function applyDraft(
  draft: Draft,
  source: Source,
): Promise<string[]> {
  const today = moscowDay();
  // Спринт, заведённый этой же репликой. «Заведи спринт по Гироскопу и положи туда задачу» —
  // обычная фраза, но сослаться на id ещё не существующего спринта модель не может: в
  // каталоге его нет. Поэтому связку держит исполнение, а не модель.
  const run: Run = { sprint: null };
  const lines: string[] = [];
  for (const intent of draft.intents) {
    try {
      lines.push(await applyIntent(intent, source, today, run));
    } catch (e: unknown) {
      lines.push(`⚠ не применил: ${errorText(e)}`);
    }
  }
  return lines;
}

/** Что накопилось за одно применение черновика. Пока это только «туда». */
interface Run {
  sprint: Sprint | null;
}

// ─── Промпт ────────────────────────────────────────────────────────────────────

/**
 * Готовый календарь на две недели вперёд. Модели считают дни недели ненадёжно — «в среду» на
 * живом прогоне превратилось в четверг. Арифметику дат проще выполнить здесь и отдать модели
 * готовое соответствие: тогда её работа сводится к выбору строки, а не к вычислению.
 */
function calendar(today: Day): string {
  const AHEAD = 14;
  const lines: string[] = [];
  for (let shift = 0; shift <= AHEAD; shift++) {
    const day = addDays(today, shift);
    const mark = shift === 0 ? " ← сегодня" : shift === 1 ? " ← завтра" : "";
    lines.push(`${day} — ${dayLabelFull(day)}${mark}`);
  }
  return `КАЛЕНДАРЬ (бери даты отсюда, сам не считай)\n${lines.join("\n")}`;
}

export function captureUser(
  speech: string,
  today: Day,
  state: Catalog,
  previous: Capture | null,
  owner: string,
): string {
  // Про владельца — первым блоком: он объясняет, что вообще значат слова в его речи. «Гироскоп»
  // и «БГ» — одно и то же ровно потому, что он это где-то про себя написал.
  const parts = [
    owner,
    calendar(today),
    `СОСТОЯНИЕ ТРЕКЕРА\n${state.text}`,
  ].filter((part) => part !== "");

  if (previous === null) {
    parts.push(`РАСШИФРОВКА\n${speech}`);
  } else {
    parts.push(
      "Это правка уже показанной карточки. Верни исправленный черновик ЦЕЛИКОМ:",
      `ИСХОДНАЯ РАСШИФРОВКА\n${previous.transcript}`,
      `РАЗОБРАНО РАНЕЕ\n${JSON.stringify(previous.draft)}`,
      `ПРАВКА ГЛЕБА\n${speech}`,
    );
  }
  return parts.join("\n\n");
}

// ─── Отсев выдуманного ─────────────────────────────────────────────────────────

/**
 * Выбрасывает намерения, которые ссылаются на несуществующую задачу, и чинит выдуманный проект.
 * Модель изредка выдаёт правдоподобный, но несуществующий id — доехав до БД, он превратился бы
 * в тихую потерю намерения, поэтому отсев происходит здесь и попадает в `note`.
 */
function plausible(draft: Draft, state: Catalog): Draft {
  const kept: Intent[] = [];
  const dropped: string[] = [];

  for (const intent of draft.intents) {
    if ("taskId" in intent && !state.taskIds.has(intent.taskId)) {
      dropped.push(`${intent.kind} по неизвестной задаче ${intent.taskId}`);
      continue;
    }
    if (intent.kind === "create-sprint" && intent.endsOn < intent.startsOn) {
      // HTTP-роут такой спринт не пропускает, а голосовой путь до этой проверки не доходил.
      // Перевёрнутый отрезок хуже пропущенного намерения: спринт не найдёт ни `currentSprint`,
      // ни каталог, ни сбор недельного отчёта — он просто выпадет из системы, оставаясь в базе.
      dropped.push(
        `спринт с концом ${intent.endsOn} раньше начала ${intent.startsOn}`,
      );
      continue;
    }
    if (
      intent.kind === "sprint-task" &&
      intent.sprintId !== undefined &&
      !state.sprintIds.has(intent.sprintId)
    ) {
      // Спринт выдуман, но задача настоящая: снимаем спринт — она уйдёт в идущий спринт
      // своего проекта, а это ровно то, что человек имел в виду в девяти случаях из десяти.
      const { sprintId: _sprintId, ...rest } = intent;
      kept.push(rest);
      continue;
    }
    if (
      (intent.kind === "create-task" || intent.kind === "create-sprint") &&
      intent.projectId !== undefined &&
      !state.projectIds.has(intent.projectId)
    ) {
      // Проект выдуман, но само дело настоящее: снимаем проект — задача уйдёт в «Разное»,
      // а спринт заведётся по названному имени проекта.
      const { projectId: _projectId, ...rest } = intent;
      kept.push(rest);
      continue;
    }
    kept.push(intent);
  }

  if (dropped.length === 0) {
    return { intents: kept, note: draft.note };
  }
  const notes = [draft.note, `пропущено: ${dropped.join(", ")}`].filter(
    (part) => part.trim() !== "",
  );
  return { intents: kept, note: notes.join(" · ") };
}

// ─── Исполнение намерений ──────────────────────────────────────────────────────

async function applyIntent(
  intent: Intent,
  source: Source,
  today: Day,
  run: Run,
): Promise<string> {
  switch (intent.kind) {
    case "create-task": {
      return createTask(intent, source, today);
    }
    case "complete-task": {
      const task = await store.task(intent.taskId);
      if (task === null) {
        return missing(intent.taskId);
      }
      await store.updateTask(task.id, { status: "done", doneAt: now() });
      if (intent.log !== undefined && intent.log.trim() !== "") {
        await store.addLog(task.id, intent.log, source);
      }
      return `✓ «${task.title}»`;
    }
    case "kill-task": {
      const task = await store.task(intent.taskId);
      if (task === null) {
        return missing(intent.taskId);
      }
      // Убитой тоже проставляем `doneAt`: иначе она не попадёт в отчёт за день, в который её
      // прикончили, и вечерний счёт «убито» всегда был бы нулевым.
      await store.updateTask(task.id, { status: "killed", doneAt: now() });
      return `✗ «${task.title}»`;
    }
    case "log-task": {
      const task = await store.task(intent.taskId);
      if (task === null) {
        return missing(intent.taskId);
      }
      await store.addLog(task.id, intent.text, source);
      if (intent.start === true && task.status === "backlog") {
        await store.updateTask(task.id, { status: "doing" });
      }
      return `… «${task.title}»`;
    }
    case "plan-task": {
      const task = await store.task(intent.taskId);
      if (task === null) {
        return missing(intent.taskId);
      }
      await store.updateTask(task.id, { plannedFor: intent.day });
      return `«${task.title}» → на ${dayLabel(intent.day)}`;
    }
    case "remind-task": {
      const task = await store.task(intent.taskId);
      if (task === null) {
        return missing(intent.taskId);
      }
      const remindTime = intent.remindTime ?? null;
      await store.updateTask(task.id, {
        remindOn: intent.remindOn,
        remindTime,
      });
      return `«${task.title}» → напоминание ${dayLabel(intent.remindOn)}${at(remindTime)}`;
    }
    case "event-task": {
      const task = await store.task(intent.taskId);
      if (task === null) {
        return missing(intent.taskId);
      }
      const eventTime = intent.eventTime ?? null;
      await store.updateTask(task.id, { eventOn: intent.eventOn, eventTime });
      return `«${task.title}» → событие ${dayLabel(intent.eventOn)}${at(eventTime)}`;
    }
    case "create-sprint": {
      return createSprint(intent, run);
    }
    case "sprint-task": {
      const task = await store.task(intent.taskId);
      if (task === null) {
        return missing(intent.taskId);
      }
      // Спринт не назван — сначала смотрим, не завела ли эта же реплика новый: «заведи
      // спринт и положи туда задачу» иначе клала бы её в текущий, то есть не туда, куда
      // человек показал. Нет и такого — берём идущий спринт проекта задачи или заводим его.
      const sprintId =
        intent.sprintId ??
        run.sprint?.id ??
        (await currentSprintId(task.projectId, today));
      const sprint = await store.sprint(sprintId);
      if (sprint === null) {
        return `⚠ спринта ${sprintId} больше нет`;
      }
      // Спринт живёт внутри проекта, поэтому задача переезжает вместе с ним: иначе она
      // осталась бы в чужом проекте, но в этом спринте — состояние, которого в домене нет.
      await store.updateTask(task.id, {
        sprintId: sprint.id,
        projectId: sprint.projectId,
      });
      return `«${task.title}» → спринт ${sprintTitle(sprint)}`;
    }
    case "journal": {
      await store.addJournal(today, intent.text, source);
      return `дневник за ${dayLabel(today)}`;
    }
  }
}

async function createSprint(
  intent: Extract<Intent, { kind: "create-sprint" }>,
  run: Run,
): Promise<string> {
  const project = await targetProject(intent.projectId, intent.projectName);
  const sprint = await store.createSprint(
    project.id,
    intent.startsOn,
    intent.endsOn,
    intent.title?.trim() ?? "",
  );
  run.sprint = sprint;
  return `спринт ${sprintTitle(sprint)} → ${project.name}`;
}

/** Как спринт называется в карточке: заголовок, если он есть, иначе — отрезок дат. */
function sprintTitle(sprint: Sprint): string {
  const dates = `${dayLabel(sprint.startsOn)} — ${dayLabel(sprint.endsOn)}`;
  return sprint.title === "" ? dates : `«${sprint.title}» ${dates}`;
}

async function createTask(
  intent: Extract<Intent, { kind: "create-task" }>,
  source: Source,
  today: Day,
): Promise<string> {
  const project = await targetProject(intent.projectId, intent.projectName);
  const sprintId =
    intent.intoCurrentSprint === true
      ? await currentSprintId(project.id, today)
      : null;

  const task = await store.createTask({
    projectId: project.id,
    sprintId,
    title: intent.title,
    source,
    plannedFor: intent.plannedFor ?? null,
    remindOn: intent.remindOn ?? null,
    remindTime: intent.remindTime ?? null,
    eventOn: intent.eventOn ?? null,
    eventTime: intent.eventTime ?? null,
  });

  if (intent.log !== undefined && intent.log.trim() !== "") {
    await store.addLog(task.id, intent.log, source);
  }

  // Дело сделано, но в трекере его не было — заводим и сразу закрываем. Без этой ветки
  // рассказ «сегодня закрыл лендинг» терялся бы: `complete-task` требует задачи из каталога,
  // а её там нет. Закрытие ставит `doneAt`, поэтому дело попадает в вечерний план/факт.
  if (intent.done === true) {
    await store.updateTask(task.id, { status: "done", doneAt: now() });
    return `✓ «${task.title}» → ${project.name}`;
  }
  return `«${task.title}» → ${project.name}${marks(task)}`;
}

/**
 * Куда класть новое дело. Порядок предпочтений: названный существующий проект → проект по
 * имени (создаём, если такого нет) → «Разное». Имя сверяем без учёта регистра: в речи
 * «нетворкинг» и «Нетворкинг» — одно и то же, а второй одноимённый проект чинить потом руками.
 */
async function targetProject(
  projectId: string | undefined,
  projectName: string | undefined,
): Promise<{ id: string; name: string }> {
  const projects = await store.projects();

  if (projectId !== undefined) {
    const known = projects.find((p) => p.id === projectId);
    if (known) {
      return known;
    }
  }

  const name = projectName?.trim() ?? "";
  if (name !== "") {
    const same = projects.find(
      (p) => p.name.toLowerCase() === name.toLowerCase(),
    );
    if (same) {
      return same;
    }
    return store.createProject(name);
  }

  return { id: await miscProject(), name: MISC_PROJECT };
}

/** Спринт на эту неделю; если его ещё нет — заводим, иначе «беру на неделю» некуда положить. */
async function currentSprintId(projectId: string, today: Day): Promise<string> {
  const existing = await store.currentSprint(projectId, today);
  if (existing) {
    return existing.id;
  }
  const created = await store.createSprint(
    projectId,
    weekStart(today),
    weekEnd(today),
    weekLabel(today),
  );
  return created.id;
}

// ─── Мелочи ────────────────────────────────────────────────────────────────────

function marks(task: Task): string {
  const parts: string[] = [];
  const { sprintId, plannedFor, remindOn, eventOn } = task;
  if (sprintId !== null) {
    parts.push("в спринте");
  }
  if (plannedFor !== null) {
    parts.push(`на ${dayLabel(plannedFor)}`);
  }
  if (remindOn !== null) {
    parts.push(`напоминание ${dayLabel(remindOn)}${at(task.remindTime)}`);
  }
  if (eventOn !== null) {
    parts.push(`событие ${dayLabel(eventOn)}${at(task.eventTime)}`);
  }
  return parts.length === 0 ? "" : ` · ${parts.join(" · ")}`;
}

function at(time: string | null): string {
  return time === null ? "" : ` ${time}`;
}

function missing(taskId: string): string {
  return `⚠ задачи ${taskId} больше нет`;
}

function now(): Instant {
  return new Date().toISOString();
}

export const onlyForTesting = { fallbackDraft, plausible };
