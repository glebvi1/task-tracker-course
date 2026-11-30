import type { Sprint } from "#src/domain/model.ts";
import { dayLabel } from "#src/domain/time.ts";

/**
 * Подпись спринта. Название необязательно — спринт по сути просто список задач на неделю,
 * поэтому без него подписью служит сам отрезок дней.
 */
export function sprintLabel(sprint: Sprint): string {
  if (sprint.title !== "") {
    return sprint.title;
  }
  return `${dayLabel(sprint.startsOn)} — ${dayLabel(sprint.endsOn)}`;
}
