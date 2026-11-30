import type { FastifyInstance } from "fastify";
import * as v from "valibot";

import { DaySchema, ReportKindSchema } from "#src/domain/model.ts";
import { monthStart, moscowDay, weekStart } from "#src/domain/time.ts";
import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { store } from "#src/server/db.ts";
import { buildReport } from "#src/server/mentor/report.ts";

// Отчёты: список готовых и сборка по кнопке. Обычно отчёт собирает планировщик по расписанию,
// но веб даёт собрать его прямо сейчас — например, чтобы посмотреть недельный разбор, не дожидаясь
// воскресенья. Сохранение отчёта — забота `buildReport`: она же знает, от какой роли он написан.

// Два способа спросить ленту: «последние N» для экрана ментора и отрезок дней для календаря.
// Календарю `limit` не годится — при двух-трёх отчётах в сутки сорок записей это две недели,
// а не месяц, который он показывает.
const QuerySchema = v.object({
  limit: v.optional(
    v.pipe(
      v.string(),
      v.transform(Number),
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(200),
    ),
  ),
  from: v.optional(DaySchema),
  to: v.optional(DaySchema),
});

const BuildBody = v.object({
  kind: ReportKindSchema,
});

const DEFAULT_LIMIT = 40;

export function registerReportRoutes(app: FastifyInstance): void {
  app.get("/api/reports", async (req, reply) => {
    await requireAuth(req);
    const { from, to, limit } = v.parse(QuerySchema, req.query);
    if ((from === undefined) !== (to === undefined)) {
      throw new HttpError(400, "нужны обе границы отрезка: from и to");
    }
    if (from !== undefined && to !== undefined) {
      if (to < from) {
        throw new HttpError(400, "конец отрезка раньше начала");
      }
      const range = await store.reportsBetween(from, to);
      return reply.send({ ok: true, result: range });
    }
    const reports = await store.reports(limit ?? DEFAULT_LIMIT);
    return reply.send({ ok: true, result: reports });
  });

  app.post("/api/reports", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(BuildBody, req.body);
    // Недельный отчёт подписывается понедельником своей недели — так его день совпадает с тем,
    // что ставит планировщик, и повторная сборка не плодит отчёты за «сегодня».
    const today = moscowDay();
    const day = periodDay(body.kind, today);
    const report = await buildReport(body.kind, day);
    return reply.send({ ok: true, result: report });
  });
}

/**
 * День, с которого собирается отчёт по кнопке. Недельный и месячный подписываются началом
 * своего периода — так их день совпадает с тем, что ставит планировщик, и повторная сборка
 * не плодит отчёты за «сегодня». Месячный собирается за текущий месяц, а не за прошлый:
 * кнопкой его жмут, чтобы посмотреть, как идёт месяц, а не чтобы догнать прогон 1-го числа.
 */
function periodDay(
  kind: v.InferOutput<typeof ReportKindSchema>,
  today: string,
) {
  if (kind === "weekly") {
    return weekStart(today);
  }
  if (kind === "monthly") {
    return monthStart(today);
  }
  return today;
}
