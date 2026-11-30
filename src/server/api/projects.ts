import type { FastifyInstance, FastifyRequest } from "fastify";
import * as v from "valibot";

import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { store } from "#src/server/db.ts";

// Проекты — главная сущность. Удаление каскадное (спринты, задачи, логи уходят вместе с
// проектом, см. схему в `db.ts`), поэтому архивация — отдельный флаг, а не мягкое удаление.

const NameSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(120),
);

const CreateBody = v.object({
  name: NameSchema,
  note: v.optional(v.string()),
});

const PatchBody = v.object({
  name: v.optional(NameSchema),
  note: v.optional(v.string()),
  archived: v.optional(v.boolean()),
});

const Params = v.object({
  id: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

export function registerProjectRoutes(app: FastifyInstance): void {
  app.post("/api/projects", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(CreateBody, req.body);
    const project = await store.createProject(body.name, body.note ?? "");
    return reply.send({ ok: true, result: project });
  });

  app.patch("/api/projects/:id", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(PatchBody, req.body);
    // Отсутствующие поля не подставляем как `undefined`: `exactOptionalPropertyTypes` запрещает
    // это, а репозиторий отличает «не трогать» именно по отсутствию ключа.
    const patch = {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.note === undefined ? {} : { note: body.note }),
      ...(body.archived === undefined ? {} : { archived: body.archived }),
    };
    const project = await store.updateProject(projectId(req), patch);
    if (!project) {
      throw new HttpError(404, "проект не найден");
    }
    return reply.send({ ok: true, result: project });
  });

  app.delete("/api/projects/:id", async (req, reply) => {
    await requireAuth(req);
    const id = projectId(req);
    const projects = await store.projects();
    if (!projects.some((p) => p.id === id)) {
      throw new HttpError(404, "проект не найден");
    }
    await store.deleteProject(id);
    return reply.send({ ok: true, result: null });
  });
}

function projectId(req: FastifyRequest): string {
  return v.parse(Params, req.params).id;
}
