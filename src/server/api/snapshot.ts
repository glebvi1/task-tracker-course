import type { FastifyInstance } from "fastify";

import type { Snapshot } from "#src/domain/model.ts";
import { addDays, moscowDay } from "#src/domain/time.ts";
import { requireAuth } from "#src/server/auth/guard.ts";
import { store } from "#src/server/db.ts";
import { routines, routineChecks } from "#src/server/routine.ts";

// Всё состояние трекера одним запросом. Система личная, объёмы маленькие, и веб всё равно
// показывает проекты, спринты и задачи вперемешку — дробить это на отдельные эндпоинты значило
// бы гонять пачку запросов ради одного экрана.

export function registerSnapshotRoutes(app: FastifyInstance): void {
  app.get("/api/snapshot", async (req, reply) => {
    await requireAuth(req);

    const [
      projects,
      goals,
      sprints,
      tasks,
      logs,
      recurrences,
      contexts,
      ownerNote,
      ownerFiles,
    ] = await Promise.all([
      store.projects(),
      store.goals(),
      store.sprints(),
      store.tasks(),
      store.logs(),
      store.recurrences(),
      // Без тел: сотни килобайт справочного материала на каждый показ экрана не нужны.
      store.projectContexts(),
      // Заметка про владельца — исключение: её правят прямо в поле, и без текста поле пустое.
      store.ownerNote(),
      store.ownerFiles(),
    ]);

    // Дни считает сервер: клиент может жить в другом поясе, а весь ритм системы — московский.
    const today = moscowDay();
    const snapshot: Snapshot = {
      routines: await routines(),
      routineChecks: await routineChecks(),
      projects,
      goals,
      sprints,
      tasks,
      logs,
      recurrences,
      contexts,
      ownerNote,
      ownerFiles,
      today,
      tomorrow: addDays(today, 1),
    };
    return reply.send({ ok: true, result: snapshot });
  });
}
