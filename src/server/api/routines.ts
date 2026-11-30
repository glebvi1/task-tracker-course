import type { FastifyInstance } from "fastify";
import * as v from "valibot";

import { DaySchema } from "#src/domain/model.ts";
import { isDay } from "#src/domain/time.ts";
import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { store } from "#src/server/db.ts";
import {
  createRoutine,
  routines,
  routineCheck,
  routineCheckRevision,
  setRoutineCheck,
  updateRoutine,
} from "#src/server/routine.ts";
import { wikiTransaction } from "#src/server/wiki-db.ts";

const name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120));
const day = v.pipe(DaySchema, v.check(isDay, "неверная дата"));
const params = v.object({ id: v.string() });

export function registerRoutineRoutes(app: FastifyInstance): void {
  app.post("/api/routines", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(v.object({ projectId: v.string(), name }), req.body);
    if (!(await store.projects()).some((p) => p.id === body.projectId)) {
      throw new HttpError(404, "проект не найден");
    }
    return reply.send({
      ok: true,
      result: await createRoutine(body.projectId, body.name),
    });
  });
  app.patch("/api/routines/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(params, req.params);
    const patch = v.parse(
      v.object({ name: v.optional(name), archived: v.optional(v.boolean()) }),
      req.body,
    );
    return reply.send({
      ok: true,
      result: await updateRoutine(id, {
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.archived === undefined ? {} : { archived: patch.archived }),
      }),
    });
  });
  app.get("/api/routine-checks/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(params, req.params);
    const [routineId, stamp] = id.split(":");
    if (!routineId || !stamp || id !== `${routineId}:${stamp}`) {
      throw new HttpError(400, "неверный ключ отметки");
    }
    const on = v.parse(day, stamp);
    if (!(await routines()).some((r) => r.id === routineId)) {
      throw new HttpError(404, "рутина не найдена");
    }
    const result = await wikiTransaction(async function read() {
      reply.header("ETag", await routineCheckRevision(id));
      return routineCheck(routineId, on);
    });
    return reply.send({ ok: true, result });
  });
  app.put("/api/routine-checks/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(params, req.params);
    const body = v.parse(
      v.object({ routineId: v.string(), day, done: v.boolean() }),
      req.body,
    );
    if (id !== `${body.routineId}:${body.day}`) {
      throw new HttpError(400, "ключ не совпадает с рутиной и днём");
    }
    return reply.send({
      ok: true,
      result: await setRoutineCheck(body.routineId, body.day, body.done),
    });
  });
}
