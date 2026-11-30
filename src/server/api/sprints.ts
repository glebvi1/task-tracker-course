import type { FastifyInstance, FastifyRequest } from "fastify";
import * as v from "valibot";

import { DaySchema } from "#src/domain/model.ts";
import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { store } from "#src/server/db.ts";

// Спринт — список задач внутри проекта, по умолчанию на неделю. Отрезок дат задаёт веб
// (режим еженедельного планирования), поэтому здесь только CRUD и проверка ссылки на проект.

const TitleSchema = v.pipe(v.string(), v.trim(), v.maxLength(120));

const CreateBody = v.object({
  projectId: v.pipe(v.string(), v.minLength(1)),
  startsOn: DaySchema,
  endsOn: DaySchema,
  title: v.optional(TitleSchema),
});

const PatchBody = v.object({
  title: v.optional(TitleSchema),
  startsOn: v.optional(DaySchema),
  endsOn: v.optional(DaySchema),
});

const Params = v.object({
  id: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

export function registerSprintRoutes(app: FastifyInstance): void {
  app.post("/api/sprints", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(CreateBody, req.body);

    // Ссылку проверяем до записи: нарушение внешнего ключа Postgres иначе улетело бы в 500,
    // а причина («нет такого проекта») осталась бы в логе сервера.
    const projects = await store.projects();
    if (!projects.some((p) => p.id === body.projectId)) {
      throw new HttpError(404, "проект не найден");
    }
    if (body.endsOn < body.startsOn) {
      throw new HttpError(400, "спринт заканчивается раньше, чем начинается");
    }

    const sprint = await store.createSprint(
      body.projectId,
      body.startsOn,
      body.endsOn,
      body.title ?? "",
    );
    return reply.send({ ok: true, result: sprint });
  });

  app.patch("/api/sprints/:id", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(PatchBody, req.body);
    const patch = {
      ...(body.title === undefined ? {} : { title: body.title }),
      ...(body.startsOn === undefined ? {} : { startsOn: body.startsOn }),
      ...(body.endsOn === undefined ? {} : { endsOn: body.endsOn }),
    };
    const sprint = await store.updateSprint(sprintId(req), patch);
    if (!sprint) {
      throw new HttpError(404, "спринт не найден");
    }
    return reply.send({ ok: true, result: sprint });
  });

  // Задачи спринта не удаляются вместе с ним: `sprint_id` в схеме зануляется (ON DELETE SET
  // NULL) — задача просто возвращается в проект вне спринта, что для трекера штатно.
  app.delete("/api/sprints/:id", async (req, reply) => {
    await requireAuth(req);
    const id = sprintId(req);
    const sprints = await store.sprints();
    if (!sprints.some((s) => s.id === id)) {
      throw new HttpError(404, "спринт не найден");
    }
    await store.deleteSprint(id);
    return reply.send({ ok: true, result: null });
  });
}

function sprintId(req: FastifyRequest): string {
  return v.parse(Params, req.params).id;
}
