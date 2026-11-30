import type { JSX } from "react";
import { Link } from "react-router-dom";

import type { Day } from "#src/domain/model.ts";
import { addDays, weekEnd, weekStart } from "#src/domain/time.ts";
import { useSnapshot } from "#src/store/store.tsx";
import { PlanFact } from "#src/ui/PlanFact.tsx";
import { Section } from "#src/ui/Section.tsx";

import { CalendarBoard } from "./CalendarBoard.tsx";
import { dayTasks } from "./CalendarDay.tsx";
import { periodTotals } from "./CalendarMonth.tsx";
import { WeekTasks } from "./WeekTasks.tsx";

export function CalendarWeek({
  anchor,
  projectId,
  onOpenDay,
}: {
  anchor: Day;
  projectId: string | null;
  onOpenDay: (day: Day) => void;
}): JSX.Element {
  const { tasks, projects } = useSnapshot();
  const visible = tasks.filter(
    (t) => projectId === null || t.projectId === projectId,
  );
  const start = weekStart(anchor);
  const end = weekEnd(anchor);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const shown = new Set(
    days.flatMap((day) => dayTasks(visible, day).map((t) => t.id)),
  );
  const { planned, done, killed, carried } = periodTotals(visible, start, end);

  return (
    <>
      <CalendarBoard
        days={days}
        projectId={projectId}
        projects={projects}
        tasks={visible}
        onOpenDay={onOpenDay}
      />
      <WeekTasks exclude={shown} from={start} projectId={projectId} to={end} />
      <Section title="План и факт недели">
        <PlanFact
          carried={carried}
          done={done}
          killed={killed}
          planned={planned}
        />
      </Section>
      <Section title="Отчёт по целям">
        <p>Количество задач и достигнутых целей за выбранный период.</p>
        <Link to="/reports">Открыть отчёты</Link>
      </Section>
    </>
  );
}
