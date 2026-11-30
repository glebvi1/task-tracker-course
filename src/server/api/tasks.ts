import type { FastifyInstance, FastifyRequest } from "fastify";
import * as v from "valibot";

import {
  DaySchema,
  type Instant,
  type TaskStatus,
  TaskStatusSchema,
  TimeSchema,
} from "#src/domain/model.ts";
import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { type TaskInput, type TaskPatch, store } from "#src/server/db.ts";

// Задачи и их логи. Ключевая тонкость PATCH: отсутствие поля в теле — «не трогать», а `null` —
// «очистить». Без этого различения нельзя снять напоминание или выкинуть задачу из спринта, и
// именно так устроен `store.updateTask`. JSON-тело даёт ровно эту семантику: отсутствующий ключ
// не доезжает до сервера вовсе, а `null` доезжает.

const TitleSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(400),
);

const CreateBody = v.object({
  projectId: v.pipe(v.string(), v.minLength(1)),
  title: TitleSchema,
  sprintId: v.optional(v.nullable(v.string())),
  status: v.optional(TaskStatusSchema),
  plannedFor: v.optional(v.nullable(DaySchema)),
  plannedWeek: v.optional(v.nullable(DaySchema)),
  remindOn: v.optional(v.nullable(DaySchema)),
  remindTime: v.optional(v.nullable(TimeSchema)),
  eventOn: v.optional(v.nullable(DaySchema)),
  eventTime: v.optional(v.nullable(TimeSchema)),
});

const PatchBody = v.object({
  projectId: v.optional(v.pipe(v.string(), v.minLength(1))),
  title: v.optional(TitleSchema),
  sprintId: v.optional(v.nullable(v.string())),
  status: v.optional(TaskStatusSchema),
  plannedFor: v.optional(v.nullable(DaySchema)),
  plannedWeek: v.optional(v.nullable(DaySchema)),
  remindOn: v.optional(v.nullable(DaySchema)),
  remindTime: v.optional(v.nullable(TimeSchema)),
  eventOn: v.optional(v.nullable(DaySchema)),
  eventTime: v.optional(v.nullable(TimeSchema)),
});

const LogBody = v.object({
  text: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

const Params = v.object({
  id: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

export function registerTaskRoutes(app: FastifyInstance): void {
  app.post("/api/tasks", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(CreateBody, req.body);
    await assertRefs(body.projectId, body.sprintId ?? null);

    // Все опциональные поля сводим к `null`: при создании «не трогать» смысла не имеет,
    // а репозиторий ждёт полный набор значений.
    const input: TaskInput = {
      projectId: body.projectId,
      title: body.title,
      source: "web",
      sprintId: body.sprintId ?? null,
      status: body.status ?? "backlog",
      plannedFor: body.plannedFor ?? null,
      ...(body.plannedWeek === undefined
        ? {}
        : { plannedWeek: body.plannedWeek }),
      remindOn: body.remindOn ?? null,
      remindTime: body.remindTime ?? null,
      eventOn: body.eventOn ?? null,
      eventTime: body.eventTime ?? null,
    };
    const created = await store.createTask(input);

    // Репозиторий ставит `doneAt = null` всегда, а отчёты считают закрытия именно по `doneAt` —
    // поэтому сразу же дописываем метку, если задачу создали уже закрытой.
    const closure = closureFor(input.status);
    if (closure.doneAt === undefined || closure.doneAt === null) {
      return reply.send({ ok: true, result: created });
    }
    const closed = await store.updateTask(created.id, closure);
    return reply.send({ ok: true, result: closed ?? created });
  });

  app.patch("/api/tasks/:id", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(PatchBody, req.body);
    const existing = await store.task(pathId(req));
    if (!existing) {
      throw new HttpError(404, "задача не найдена");
    }
    const projectId = body.projectId ?? existing.projectId;
    const moved = projectId !== existing.projectId;
    const sprintId =
      body.sprintId === undefined
        ? moved
          ? null
          : existing.sprintId
        : body.sprintId;
    if (body.projectId !== undefined || body.sprintId !== undefined) {
      await assertRefs(projectId, sprintId);
    }

    const patch: TaskPatch = {
      ...(body.projectId === undefined ? {} : { projectId: body.projectId }),
      ...(body.title === undefined ? {} : { title: body.title }),
      ...(body.sprintId === undefined && !moved ? {} : { sprintId }),
      ...(body.status === undefined ? {} : { status: body.status }),
      ...(body.plannedFor === undefined ? {} : { plannedFor: body.plannedFor }),
      ...(body.plannedWeek === undefined
        ? {}
        : { plannedWeek: body.plannedWeek }),
      ...(body.remindOn === undefined ? {} : { remindOn: body.remindOn }),
      ...(body.remindTime === undefined ? {} : { remindTime: body.remindTime }),
      ...(body.eventOn === undefined ? {} : { eventOn: body.eventOn }),
      ...(body.eventTime === undefined ? {} : { eventTime: body.eventTime }),
      ...closureFor(body.status),
    };

    const task = await store.updateTask(pathId(req), patch);
    if (!task) {
      throw new HttpError(404, "задача не найдена");
    }
    return reply.send({ ok: true, result: task });
  });

  app.delete("/api/tasks/:id", async (req, reply) => {
    await requireAuth(req);
    const id = pathId(req);
    if (!(await store.task(id))) {
      throw new HttpError(404, "задача не найдена");
    }
    await store.deleteTask(id);
    return reply.send({ ok: true, result: null });
  });

  // ── Лог задачи ───────────────────────────────────────────────────────────────

  app.post("/api/tasks/:id/logs", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(LogBody, req.body);
    const id = pathId(req);
    if (!(await store.task(id))) {
      throw new HttpError(404, "задача не найдена");
    }
    const log = await store.addLog(id, body.text, "web");
    return reply.send({ ok: true, result: log });
  });

  // Лог — не только приёмник для агента: человек правит в нём собственные формулировки и
  // подчищает то, что бот разобрал с голоса неточно. Поэтому запись редактируемая.
  app.patch("/api/logs/:id", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(LogBody, req.body);
    const log = await store.updateLog(pathId(req), body.text);
    if (!log) {
      throw new HttpError(404, "запись лога не найдена");
    }
    return reply.send({ ok: true, result: log });
  });

  app.delete("/api/logs/:id", async (req, reply) => {
    await requireAuth(req);
    const id = pathId(req);
    // Отдельного геттера записи в репозитории нет: логов личного трекера мало, и один
    // общий список дешевле, чем ещё один запрос в схеме ради проверки существования.
    const logs = await store.logs();
    if (!logs.some((l) => l.id === id)) {
      throw new HttpError(404, "запись лога не найдена");
    }
    await store.deleteLog(id);
    return reply.send({ ok: true, result: null });
  });
}

/**
 * Метка закрытия по новому статусу: `done`/`killed` проставляют её, возврат в работу — снимает.
 * Пустой объект (статус не менялся) не трогает поле вовсе.
 */
function closureFor(status: TaskStatus | undefined): {
  doneAt?: Instant | null;
} {
  if (status === undefined) {
    return {};
  }
  const closed = status === "done" || status === "killed";
  return { doneAt: closed ? new Date().toISOString() : null };
}

/**
 * Проверка ссылок до записи: нарушение внешнего ключа Postgres иначе улетело бы в generic-500,
 * а пользователю нужен внятный 404 с причиной.
 */
async function assertRefs(
  projectId: string | undefined,
  sprintId: string | null,
): Promise<void> {
  if (projectId !== undefined) {
    const projects = await store.projects();
    if (!projects.some((p) => p.id === projectId)) {
      throw new HttpError(404, "проект не найден");
    }
  }
  if (sprintId !== null) {
    const sprints = await store.sprints();
    const sprint = sprints.find((s) => s.id === sprintId);
    if (!sprint) {
      throw new HttpError(404, "спринт не найден");
    }
    if (projectId !== undefined && sprint.projectId !== projectId) {
      throw new HttpError(400, "спринт принадлежит другому проекту");
    }
  }
}

/** `:id` из пути — здесь это и id задачи, и id записи лога (`DELETE /api/logs/:id`). */
function pathId(req: FastifyRequest): string {
  return v.parse(Params, req.params).id;
}
