import type { FastifyInstance } from "fastify";
import * as v from "valibot";

import { DaySchema } from "#src/domain/model.ts";
import { isDay, moscowDay } from "#src/domain/time.ts";
import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { store } from "#src/server/db.ts";

const CalendarDay = v.pipe(DaySchema, v.check(isDay, "неверная дата"));
const QuerySchema = v.object({
  from: v.optional(CalendarDay, "0001-01-01"),
  to: v.optional(CalendarDay, "9999-12-31"),
});
const Text = v.pipe(
  v.string(),
  v.check((text) => text.trim().length > 0, "запись пуста"),
);
const CreateBody = v.object({
  text: Text,
  day: v.optional(CalendarDay),
  requestId: v.optional(v.pipe(v.string(), v.uuid())),
});
const UpdateBody = v.object({ text: Text, day: CalendarDay });
const Params = v.object({ id: v.string() });

export function registerJournalRoutes(app: FastifyInstance): void {
  app.get("/api/journal", async (req, reply) => {
    await requireAuth(req);
    const query = v.parse(QuerySchema, req.query);
    if (query.to < query.from) {
      throw new HttpError(400, "конец периода раньше начала");
    }
    const entries = await store.journalBetween(query.from, query.to);
    return reply.send({ ok: true, result: entries });
  });

  app.post("/api/journal", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(CreateBody, req.body);
    const day = body.day ?? moscowDay();
    const entry = await store.addJournal(day, body.text, "web", body.requestId);
    if (entry.day !== day || entry.text !== body.text) {
      throw new HttpError(
        409,
        "Запись с этим ключом уже сохранена. Перечитайте дневник или сохраните текст отдельной записью.",
      );
    }
    return reply.send({ ok: true, result: entry });
  });

  app.patch("/api/journal/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(Params, req.params);
    const body = v.parse(UpdateBody, req.body);
    const entry = await store.updateJournal(id, body.day, body.text);
    if (entry === null) {
      throw new HttpError(404, "запись не найдена");
    }
    return reply.send({ ok: true, result: entry });
  });

  app.delete("/api/journal/:id", async (req, reply) => {
    await requireAuth(req);
    const { id } = v.parse(Params, req.params);
    if (!(await store.deleteJournal(id))) {
      throw new HttpError(404, "запись не найдена");
    }
    return reply.send({ ok: true, result: null });
  });
}
