import type { FastifyInstance, FastifyRequest } from "fastify";
import * as v from "valibot";

import {
  DaySchema,
  type GoalPeriod,
  GoalPeriodSchema,
  GoalStatusSchema,
  type Instant,
} from "#src/domain/model.ts";
import { HttpError, requireAuth } from "#src/server/auth/guard.ts";
import { type GoalInput, type GoalPatch, store } from "#src/server/db.ts";

const TextSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(800),
);

const CreateBody = v.object({
  projectId: v.pipe(v.string(), v.trim(), v.minLength(1)),
  period: GoalPeriodSchema,
  startsOn: DaySchema,
  description: TextSchema,
  completionCriterion: TextSchema,
  status: v.optional(GoalStatusSchema),
});

const PatchBody = v.object({
  projectId: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1))),
  period: v.optional(GoalPeriodSchema),
  startsOn: v.optional(DaySchema),
  description: v.optional(TextSchema),
  completionCriterion: v.optional(TextSchema),
  status: v.optional(GoalStatusSchema),
});

const Params = v.object({
  id: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

export function registerGoalRoutes(app: FastifyInstance): void {
  app.post("/api/goals", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(CreateBody, req.body);
    await assertProject(body.projectId);
    assertPeriodStart(body.period, body.startsOn);

    const input: GoalInput = {
      projectId: body.projectId,
      period: body.period,
      startsOn: body.startsOn,
      description: body.description,
      completionCriterion: body.completionCriterion,
      ...(body.status === undefined ? {} : { status: body.status }),
    };
    const goal = await store.createGoal(input);
    return reply.send({ ok: true, result: goal });
  });

  app.patch("/api/goals/:id", async (req, reply) => {
    await requireAuth(req);
    const body = v.parse(PatchBody, req.body);
    const id = goalId(req);
    const existing = await store.goal(id);
    if (!existing) {
      throw new HttpError(404, "цель не найдена");
    }
    if (body.projectId !== undefined) {
      await assertProject(body.projectId);
    }
    assertPeriodStart(
      body.period ?? existing.period,
      body.startsOn ?? existing.startsOn,
    );

    const patch: GoalPatch = {
      ...(body.projectId === undefined ? {} : { projectId: body.projectId }),
      ...(body.period === undefined ? {} : { period: body.period }),
      ...(body.startsOn === undefined ? {} : { startsOn: body.startsOn }),
      ...(body.description === undefined
        ? {}
        : { description: body.description }),
      ...(body.completionCriterion === undefined
        ? {}
        : { completionCriterion: body.completionCriterion }),
      ...(body.status === undefined ? {} : { status: body.status }),
      ...closureFor(body.status),
    };
    const goal = await store.updateGoal(id, patch);
    if (!goal) {
      throw new HttpError(404, "цель не найдена");
    }
    return reply.send({ ok: true, result: goal });
  });

  app.delete("/api/goals/:id", async (req, reply) => {
    await requireAuth(req);
    const id = goalId(req);
    if (!(await store.goal(id))) {
      throw new HttpError(404, "цель не найдена");
    }
    await store.deleteGoal(id);
    return reply.send({ ok: true, result: null });
  });
}

function goalId(req: FastifyRequest): string {
  return v.parse(Params, req.params).id;
}

async function assertProject(projectId: string): Promise<void> {
  const projects = await store.projects();
  if (!projects.some((project) => project.id === projectId)) {
    throw new HttpError(404, "проект не найден");
  }
}

function assertPeriodStart(period: GoalPeriod, startsOn: string): void {
  const monthStart = /^\d{4}-(0[1-9]|1[0-2])-01$/.test(startsOn);
  const valid =
    period === "month" ? monthStart : /^\d{4}-01-01$/.test(startsOn);
  if (!valid) {
    throw new HttpError(
      400,
      period === "month"
        ? "месячная цель должна начинаться первого числа месяца"
        : "годовая цель должна начинаться первого января",
    );
  }
}

function closureFor(status: "active" | "done" | undefined): {
  doneAt?: Instant | null;
} {
  if (status === undefined) {
    return {};
  }
  return { doneAt: status === "done" ? new Date().toISOString() : null };
}
