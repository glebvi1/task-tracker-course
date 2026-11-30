import type { CSSProperties, JSX } from "react";

import type { Day, Project, Task } from "#src/domain/model.ts";
import {
  addDays,
  daysBetween,
  monthEnd,
  monthLabel,
  monthStart,
  moscowDay,
  weekStart,
  withinDays,
} from "#src/domain/time.ts";
import { useSnapshot } from "#src/store/store.tsx";
import { PlanFact } from "#src/ui/PlanFact.tsx";
import { Section } from "#src/ui/Section.tsx";
import { projectColor, withAlpha } from "#src/ui/project-color.ts";

import { CalendarBoard } from "./CalendarBoard.tsx";
import styles from "./CalendarMonth.module.scss";
import { Goals } from "./Goals.tsx";

// Цели месяца сохраняются рядом с доской: смена представления задач не должна прятать
// долгосрочный результат, ради которого планируется этот месяц.
export function CalendarMonth({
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

  const start = monthStart(anchor);
  const end = monthEnd(anchor);
  const days = monthGrid(start);
  const { planned, done, killed, carried } = periodTotals(visible, start, end);
  const spend = projectSpend(visible, projects, start, end);
  const columns = monthDays(start, end);

  return (
    <>
      <Goals period="month" startsOn={start} />

      <CalendarBoard
        currentMonth={start.slice(0, 7)}
        days={days}
        projectId={projectId}
        projects={projects}
        tasks={visible}
        onOpenDay={onOpenDay}
      />

      {spend.length > 0 && (
        <Section
          note={`закрыто ${String(done)}`}
          title={`Куда ушёл ${monthLabel(start)}`}
        >
          <div className={styles.spend}>
            {spend.map((row) => (
              <SpendRow key={row.project.id} days={columns} row={row} />
            ))}
          </div>
        </Section>
      )}

      <Section title="План и факт месяца">
        <PlanFact
          carried={carried}
          done={done}
          killed={killed}
          planned={planned}
        />
      </Section>
    </>
  );
}

/**
 * План/факт отрезка, посчитанный по тем же задачам, что видны на доске. Цифры отчёта здесь
 * не годятся: план периода сервер считает по спринтам, и полоса под сеткой разошлась бы с
 * тем, что человек только что пересчитал глазами.
 */
export function periodTotals(
  tasks: readonly Task[],
  from: Day,
  to: Day,
): { planned: number; done: number; killed: number; carried: number } {
  let planned = 0;
  let done = 0;
  let killed = 0;
  let carried = 0;

  for (const task of tasks) {
    const day =
      task.plannedFor ??
      task.eventOn ??
      (task.plannedWeek == null ? task.remindOn : null);
    const placement = day ?? task.plannedWeek ?? null;
    const inPlan = placement !== null && withinDays(placement, from, to);
    const closed = closedOn(task);
    if (closed !== null && withinDays(closed, from, to)) {
      done += 1;
    }
    if (!inPlan) {
      continue;
    }
    planned += 1;
    if (task.status === "killed") {
      killed += 1;
    }
    if (task.status === "backlog" || task.status === "doing") {
      carried += 1;
    }
  }

  return { planned, done, killed, carried };
}

// ─── Куда ушёл месяц ───────────────────────────────────────────────────────────

interface Spend {
  readonly project: Project;
  readonly perDay: ReadonlyMap<Day, number>;
  readonly total: number;
}

function SpendRow({
  row,
  days,
}: {
  row: Spend;
  days: readonly Day[];
}): JSX.Element {
  const color = projectColor(row.project.id, row.project.system);
  const track: CSSProperties = {
    gridTemplateColumns: `repeat(${String(days.length)}, 1fr)`,
  };

  return (
    <div className={styles.spendRow}>
      <span className={styles.spendName} title={row.project.name}>
        {row.project.name}
      </span>
      <span className={styles.spendTrack} style={track}>
        {days.map((day) => {
          const count = row.perDay.get(day) ?? 0;
          return (
            <span
              key={day}
              className={styles.spendCell}
              style={
                count === 0
                  ? {}
                  : { background: withAlpha(color, density(count)) }
              }
              title={`${day}: ${String(count)}`}
            />
          );
        })}
      </span>
      <span className={styles.spendCount}>{String(row.total)}</span>
    </div>
  );
}

function projectSpend(
  tasks: readonly Task[],
  projects: readonly Project[],
  from: Day,
  to: Day,
): Spend[] {
  const counts = new Map<string, Map<Day, number>>();
  for (const task of tasks) {
    const day = closedOn(task);
    if (day === null || !withinDays(day, from, to)) {
      continue;
    }
    const perDay = counts.get(task.projectId) ?? new Map<Day, number>();
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
    counts.set(task.projectId, perDay);
  }

  const rows: Spend[] = [];
  for (const project of projects) {
    const perDay = counts.get(project.id);
    if (perDay === undefined) {
      continue;
    }
    let total = 0;
    for (const n of perDay.values()) {
      total += n;
    }
    rows.push({ project, perDay, total });
  }
  return rows.sort((a, b) => b.total - a.total);
}

/** Плотность клетки: четыре ступени прозрачности одного цвета, дальше насыщать нечем. */
function density(count: number): string {
  return DENSITY[Math.min(count, DENSITY.length) - 1] ?? "33";
}

const DENSITY = ["33", "66", "99", "cc"];

// ─── Мелочи ────────────────────────────────────────────────────────────────────

/** Шесть недель с понедельника: высота сетки не должна прыгать от месяца к месяцу. */
function monthGrid(start: Day): Day[] {
  const first = weekStart(start);
  return Array.from({ length: 42 }, (_, i) => addDays(first, i));
}

function monthDays(start: Day, end: Day): Day[] {
  const length = daysBetween(start, end) + 1;
  return Array.from({ length }, (_, i) => addDays(start, i));
}

/** День закрытия задачи по Москве. У незакрытой — `null`. */
function closedOn(task: Task): Day | null {
  const { doneAt } = task;
  if (doneAt === null || task.status !== "done") {
    return null;
  }
  return moscowDay(new Date(doneAt));
}
