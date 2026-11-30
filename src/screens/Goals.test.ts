import { describe, expect, it } from "vitest";

import type { Goal } from "#src/domain/model.ts";

import { onlyForTesting as goals } from "./Goals.tsx";

const { goalReview } = goals;

describe(goalReview, () => {
  it("оставляет выбранный период и разделяет цели для обзора", () => {
    const input = [
      goal({ id: "done", status: "done", createdAt: "2026-01-03T10:00:00Z" }),
      goal({ id: "later", createdAt: "2026-01-02T10:00:00Z" }),
      goal({ id: "earlier", createdAt: "2026-01-01T10:00:00Z" }),
      goal({ id: "other-month", period: "month" }),
      goal({ id: "other-year", startsOn: "2027-01-01" }),
    ];

    const review = goalReview(input, "year", "2026-01-01");

    expect(review.active.map(({ id }) => id)).toStrictEqual([
      "earlier",
      "later",
    ]);
    expect(review.done.map(({ id }) => id)).toStrictEqual(["done"]);
    expect(input.map(({ id }) => id)).toStrictEqual([
      "done",
      "later",
      "earlier",
      "other-month",
      "other-year",
    ]);
  });
});

function goal(patch: Partial<Goal>): Goal {
  return {
    completionCriterion: "Версия открывается на проде",
    createdAt: "2026-01-01T10:00:00Z",
    description: "Запустить трекер",
    doneAt: null,
    id: "g1",
    period: "year",
    projectId: "p1",
    startsOn: "2026-01-01",
    status: "active",
    ...patch,
  };
}
