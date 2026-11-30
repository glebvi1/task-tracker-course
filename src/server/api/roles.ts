import type { FastifyInstance } from "fastify";
import * as v from "valibot";

import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { store } from "#src/server/db.ts";

// Пять ролей ментора. Слот — устойчивый ключ (1…5): правка в вебе переписывает содержимое
// слота, а не заводит шестую роль, поэтому здесь PUT, а не POST.
//
// Назначение основной роли — отдельный роут, а не поле в теле PUT: «основная» — свойство не
// роли, а всего набора (она ровно одна), и выражать его переключением флага у пятерых по
// очереди значило бы пускать набор через состояние, в котором основной нет вовсе.

const SlotParams = v.object({
  slot: v.pipe(
    v.string(),
    v.transform(Number),
    v.number(),
    v.integer(),
    v.minValue(1),
    v.maxValue(5),
  ),
});

const RoleBody = v.object({
  name: v.pipe(v.string(), v.trim(), v.maxLength(80)),
  persona: v.pipe(v.string(), v.trim(), v.maxLength(4000)),
  enabled: v.boolean(),
});

export function registerRoleRoutes(app: FastifyInstance): void {
  app.get("/api/roles", async (req, reply) => {
    await requireAuth(req);
    const roles = await store.roles();
    return reply.send({ ok: true, result: roles });
  });

  app.put("/api/roles/:slot", async (req, reply) => {
    await requireAuth(req);
    const { slot } = v.parse(SlotParams, req.params);
    const body = v.parse(RoleBody, req.body);
    const role = await store.saveRole(slot, body);
    return reply.send({ ok: true, result: role });
  });

  app.put("/api/roles/:slot/primary", async (req, reply) => {
    await requireAuth(req);
    const { slot } = v.parse(SlotParams, req.params);
    const role = await store.setPrimaryRole(slot);
    if (!role) {
      throw new HttpError(404, "роль не найдена");
    }
    return reply.send({ ok: true, result: role });
  });
}
