import type { Day } from "#src/domain/model.ts";
import { isDay, weekStart } from "#src/domain/time.ts";

interface Plan {
  readonly plannedFor?: Day | null | undefined;
  readonly eventOn?: Day | null | undefined;
  readonly plannedWeek?: Day | null | undefined;
}

/** Отсутствие даты в патче отличается от явного снятия дня. */
export function taskPlan(
  existing: Plan,
  patch: Plan,
): { ok: true; plannedWeek: Day | null } | { ok: false; error: string } {
  for (const day of [patch.plannedFor, patch.eventOn, patch.plannedWeek]) {
    if (day != null && !isDay(day)) {
      return { ok: false, error: "некорректная календарная дата" };
    }
  }
  const requested = patch.plannedWeek;
  if (requested != null && weekStart(requested) !== requested) {
    return { ok: false, error: "неделя должна начинаться в понедельник" };
  }
  const plannedFor =
    patch.plannedFor === undefined ? existing.plannedFor : patch.plannedFor;
  const eventOn =
    patch.eventOn === undefined ? existing.eventOn : patch.eventOn;
  const day = plannedFor ?? eventOn;
  if (day != null) {
    const week = weekStart(day);
    if (requested !== undefined && requested !== week) {
      return {
        ok: false,
        error:
          "для смены недели явно выберите дату новой недели или снимите дату",
      };
    }
    return { ok: true, plannedWeek: week };
  }
  return {
    ok: true,
    plannedWeek:
      requested === undefined
        ? (existing.plannedWeek ??
          (existing.plannedFor != null
            ? weekStart(existing.plannedFor)
            : existing.eventOn != null
              ? weekStart(existing.eventOn)
              : null))
        : requested,
  };
}
