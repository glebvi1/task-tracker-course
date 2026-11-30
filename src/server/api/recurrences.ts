import type { FastifyInstance, FastifyRequest } from "fastify";
import * as v from "valibot";

import {
  DaySchema,
  RecurFreqSchema,
  RecurLandingSchema,
  TimeSchema,
} from "#src/domain/model.ts";
import { moscowDay } from "#src/domain/time.ts";
import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { type RecurrencePatch, store } from "#src/server/db.ts";
import { materializeOne } from "#src/server/schedule/recurrence.ts";

// Правила повторения. Список едет в снапшоте — отдельного GET здесь нет, как и у задач.
//
// Каждое изменение расписания сразу пересобирает БУДУЩИЕ вхождения: снимает незакрытые и
// материализует заново. Закрытые не трогаются — правка расписания не должна стирать историю
// уже сделанного.

const CreateBody = v.object({
  projectId: v.pipe(v.string(), v.minLength(1)),
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(400)),
  freq: RecurFreqSchema,
  startsOn: DaySchema,
  endsOn: v.optional(v.nullable(DaySchema)),
  landsAs: v.optional(RecurLandingSchema),
  atTime: v.optional(v.nullable(TimeSchema)),
});

const PatchBody = v.object({
  title: v.optional(
    v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(400)),
  ),
  freq: v.optional(RecurFreqSchema),
  startsOn: v.optional(DaySchema),
  endsOn: v.optional(v.nullable(DaySchema)),
  landsAs: v.optional(RecurLandingSchema),
  atTime: v.optional(v.nullable(TimeSchema)),
  enabled: v.optional(v.boolean()),
});

const Params = v.object({
  id: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

export function registerRecurrenceRoutes(app: FastifyInstance): void {
  app.post("/api/recurrences", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(CreateBody, req.body);
    const projects = await store.projects();
    if (!projects.some((p) => p.id === body.projectId)) {
      throw new HttpError(404, "проект не найден");
    }
    if (body.endsOn != null && body.endsOn < body.startsOn) {
      throw new HttpError(400, "конец правила раньше его начала");
    }

    // Опциональные поля разложены по одному, а не одним spread'ом: в теле запроса
    // отсутствие ключа — это `undefined`, а репозиторий ждёт либо значение, либо `null`.
    const rule = await store.createRecurrence({
      projectId: body.projectId,
      title: body.title,
      freq: body.freq,
      startsOn: body.startsOn,
      endsOn: body.endsOn ?? null,
      landsAs: body.landsAs ?? "remind",
      atTime: body.atTime ?? null,
    });
    // Материализуем сразу, а не ждём ночного прогона: правило, заведённое днём, должно
    // появиться задачами тут же — иначе человек решит, что оно не сработало.
    await materializeOne(rule, moscowDay());
    return reply.send({ ok: true, result: rule });
  });

  app.patch("/api/recurrences/:id", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(PatchBody, req.body);
    const id = pathId(req);
    // `undefined` = «не трогать», `null` = «очистить» — то же различение, что у задач.
    const patch: RecurrencePatch = {
      ...(body.title === undefined ? {} : { title: body.title }),
      ...(body.freq === undefined ? {} : { freq: body.freq }),
      ...(body.startsOn === undefined ? {} : { startsOn: body.startsOn }),
      ...(body.endsOn === undefined ? {} : { endsOn: body.endsOn }),
      ...(body.landsAs === undefined ? {} : { landsAs: body.landsAs }),
      ...(body.atTime === undefined ? {} : { atTime: body.atTime }),
      ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
    };

    // Проверяем ДО записи, как и в POST: иначе правило успевало осесть в базе с перевёрнутым
    // диапазоном, а вызывающий получал 400 — состояние расходилось бы с ответом API.
    const current = (await store.recurrences()).find((r) => r.id === id);
    if (current === undefined) {
      throw new HttpError(404, "правило не найдено");
    }
    const startsOn = patch.startsOn ?? current.startsOn;
    const endsOn = patch.endsOn === undefined ? current.endsOn : patch.endsOn;
    if (endsOn !== null && endsOn < startsOn) {
      throw new HttpError(400, "конец правила раньше его начала");
    }

    const rule = await store.updateRecurrence(id, patch);
    if (!rule) {
      throw new HttpError(404, "правило не найдено");
    }

    const today = moscowDay();
    await store.dropFutureOccurrences(rule.id, today);
    if (rule.enabled) {
      await materializeOne(rule, today);
    }
    return reply.send({ ok: true, result: rule });
  });

  app.delete("/api/recurrences/:id", async (req, reply) => {
    await requireAuth(req);
    const id = pathId(req);
    const rules = await store.recurrences();
    if (!rules.some((r) => r.id === id)) {
      throw new HttpError(404, "правило не найдено");
    }
    // Сначала будущие вхождения, потом само правило: у задачи `recurrence_id` уходит в NULL
    // по каскаду, и после удаления правила отличить его вхождения было бы уже не по чему.
    await store.dropFutureOccurrences(id, moscowDay());
    await store.deleteRecurrence(id);
    return reply.send({ ok: true, result: null });
  });
}

function pathId(req: FastifyRequest): string {
  return v.parse(Params, req.params).id;
}
