import type { TaskInput } from "#src/api/client.ts";
import type { Day, Task } from "#src/domain/model.ts";

// У задачи могут быть разные дни плана, встречи и напоминания. Переносится только
// представление из исходного дня; перенос встречи не должен молча переназначать напоминание.
export function calendarMove(
  task: Task,
  from: Day,
  to: Day,
): Partial<TaskInput> | null {
  if (from === to) {
    return null;
  }
  const patch: Partial<TaskInput> = {};
  if (task.plannedFor === from) {
    patch.plannedFor = to;
  }
  if (task.eventOn === from) {
    patch.eventOn = to;
  }
  if (task.remindOn === from) {
    patch.remindOn = to;
  }
  return Object.keys(patch).length === 0 ? null : patch;
}
