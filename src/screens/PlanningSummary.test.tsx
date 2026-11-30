import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WeekPlan } from "#src/api/client.ts";

import { onlyForTesting } from "./PlanningSummary.tsx";

const { OriginalPlan } = onlyForTesting;

describe(OriginalPlan, () => {
  it("отличает отсутствие подтверждения от пустого первоначального плана", () => {
    const unconfirmed = markup({ confirmedAt: null, initial: null });
    const empty = markup({
      confirmedAt: "2026-10-25T12:00:00.000Z",
      initial: [],
    });
    expect(unconfirmed).toContain(
      "Первое подтверждение сохранит первоначальный план",
    );
    expect(unconfirmed).not.toContain("Подтверждён пустой");
    expect(empty).toContain("Подтверждён пустой первоначальный план");
    expect(empty).not.toContain("Первое подтверждение");
  });
});

function markup(patch: Pick<WeekPlan, "confirmedAt" | "initial">): string {
  return renderToStaticMarkup(
    createElement(OriginalPlan, {
      plan: { week: "2026-10-19", current: [], ...patch },
    }),
  );
}
