import { createHash, timingSafeEqual } from "node:crypto";

import type { FastifyInstance } from "fastify";
import * as v from "valibot";

import {
  type Day,
  DaySchema,
  GoalLinkDecisionSchema,
  GoalPeriodSchema,
  type GoalReportArchive,
} from "#src/domain/model.ts";
import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { store } from "#src/server/db.ts";
import { GOAL_ACTION_BRIEF_VERSION } from "#src/server/goal-report/brief.ts";

const QuerySchema = v.object({
  week: v.optional(DaySchema),
  horizon: v.optional(GoalPeriodSchema, "year"),
});
const ParamsSchema = v.object({ id: v.string() });
const DecisionSchema = v.object({
  decision: v.pipe(
    GoalLinkDecisionSchema,
    v.check((decision) => decision !== "suggested", "нужно принять решение"),
  ),
});

export function registerGoalReportRoutes(app: FastifyInstance): void {
  app.get(
    "/api/goal-reports",
    { preHandler: requireAuth },
    async (req, reply) => {
      const { week, horizon } = v.parse(QuerySchema, req.query);
      reply.header("cache-control", "no-store, private");
      return reply.send({ ok: true, result: await archive(week, horizon) });
    },
  );

  app.get("/api/public/goal-reports", async (req, reply) => {
    if (!(await validCapability(req.headers.authorization))) {
      // Не отличаем неверный ключ от отсутствующего архива и не раскрываем capability в ответе.
      return reply.code(404).send({ ok: false, detail: "не найдено" });
    }
    const { week, horizon } = v.parse(QuerySchema, req.query);
    reply.header("cache-control", "no-store, private");
    return reply.send({ ok: true, result: await archive(week, horizon) });
  });

  app.patch("/api/goal-links/:id", async (req, reply) => {
    await requireAuth(req);
    return reply.send({ ok: true, result: await decide(req.params, req.body) });
  });

  app.patch("/api/public/goal-links/:id", async (req, reply) => {
    if (!(await validCapability(req.headers.authorization))) {
      return reply.code(404).send({ ok: false, detail: "не найдено" });
    }
    return reply.send({ ok: true, result: await decide(req.params, req.body) });
  });
}

async function archive(
  week: Day | undefined,
  horizon: "month" | "year",
): Promise<GoalReportArchive> {
  const [monthReports, yearReports] = await Promise.all([
    store.goalWeeklyReports("month"),
    store.goalWeeklyReports("year"),
  ]);
  const visibleMonth = monthReports.filter((report) => report.goals.length > 0);
  const visibleYear = yearReports.filter((report) => report.goals.length > 0);
  const reports = horizon === "month" ? visibleMonth : visibleYear;
  const selected =
    week === undefined
      ? (reports.at(0) ?? null)
      : (reports.find((report) => report.periodStart === week) ?? null);
  const brief =
    selected === null
      ? null
      : await store.goalActionBrief(selected.id, GOAL_ACTION_BRIEF_VERSION);
  const proposalIds = new Set(
    selected?.suggestedLinks.map((proposal) => proposal.id) ?? [],
  );
  const linkStates = (await store.goalLinks()).filter((link) =>
    proposalIds.has(link.id),
  );
  return {
    horizon,
    availableHorizons: [
      ...(visibleYear.length > 0 ? (["year"] as const) : []),
      ...(visibleMonth.length > 0 ? (["month"] as const) : []),
    ],
    weeks: reports.map((report) => ({
      horizon: report.horizon,
      periodStart: report.periodStart,
      periodEnd: report.periodEnd,
      generatedAt: report.generatedAt,
    })),
    selected,
    brief,
    linkStates,
  };
}

async function decide(params: unknown, body: unknown) {
  const { id } = v.parse(ParamsSchema, params);
  const parsed = v.parse(DecisionSchema, body);
  const decision = parsed.decision === "confirmed" ? "confirmed" : "rejected";
  if (!(await proposed(id))) {
    // Capability не получает право создавать произвольные связи по угаданным id.
    throw new HttpError(404, "предложенная связь не найдена");
  }
  const link = await store.decideGoalLink(id, decision);
  if (link === null) {
    throw new HttpError(404, "предложенная связь не найдена");
  }
  return link;
}

async function proposed(id: string): Promise<boolean> {
  const reports = await Promise.all([
    store.goalWeeklyReports("month"),
    store.goalWeeklyReports("year"),
  ]);
  return reports
    .flat()
    .some((report) => report.suggestedLinks.some((link) => link.id === id));
}

async function validCapability(header: string | undefined): Promise<boolean> {
  const supplied = bearer(header);
  return (
    supplied !== null && sameSecret(supplied, await store.goalReportAccessKey())
  );
}

function bearer(header: string | undefined): string | null {
  const match = /^Bearer ([A-Za-z0-9_-]+)$/.exec(header ?? "");
  return match?.[1] ?? null;
}

function sameSecret(supplied: string, expected: string): boolean {
  const left = createHash("sha256").update(supplied).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
}

export const onlyForTesting = { archive, bearer, sameSecret, proposed };
