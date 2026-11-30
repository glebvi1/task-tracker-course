import { type JSX, useState } from "react";

import type { Day, Task } from "#src/domain/model.ts";
import {
  numericReport,
  type ReportPeriod,
} from "#src/domain/numeric-report.ts";
import {
  addDays,
  dayLabel,
  monthLabel,
  moscowDay,
  weekLabel,
} from "#src/domain/time.ts";
import { useSnapshot } from "#src/store/store.tsx";
import { PageHead } from "#src/ui/PageHead.tsx";

import styles from "./Reports.module.scss";

export function Reports(): JSX.Element {
  const { today, tasks, goals } = useSnapshot();
  const [period, setPeriod] = useState<ReportPeriod>("week");
  const [anchor, setAnchor] = useState(today);
  const report = numericReport(tasks, goals, period, anchor);
  const activity = dailyCompletions(tasks, report.from, report.to);
  const maximum = Math.max(1, ...activity.map((day) => day.count));
  const completion =
    report.planned === 0 ? 0 : (report.plannedDone / report.planned) * 100;
  const title =
    period === "day"
      ? dayLabel(anchor)
      : period === "week"
        ? weekLabel(anchor)
        : monthLabel(anchor);
  const rows = [
    ["Запланировано задач", report.planned],
    ["Из плана выполнено", report.plannedDone],
    ["Из плана отменено", report.plannedKilled],
    ["Из плана ещё не закончено", report.plannedOpen],
    ["Всего завершено за период, включая внеплановые", report.completed],
    [
      period === "month"
        ? "Целей месяца ещё не достигнуто"
        : "Целей года ещё не достигнуто",
      report.activeGoals,
    ],
    [
      period === "month" ? "Целей месяца достигнуто" : "Целей года достигнуто",
      report.doneGoals,
    ],
  ];
  return (
    <>
      <PageHead hint="Задачи и цели в цифрах" title="Отчёты" />
      <div className={styles.controls}>
        <label>
          Период
          <select
            value={period}
            onChange={(e) => {
              const selected = PERIODS.find((p) => p.id === e.target.value);
              if (selected) {
                setPeriod(selected.id);
              }
            }}
          >
            {PERIODS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Дата
          <input
            type="date"
            value={anchor}
            onChange={(e) => {
              if (e.target.value) {
                setAnchor(e.target.value);
              }
            }}
          />
        </label>
      </div>
      <h2 className={styles.title}>{title}</h2>
      <section className={styles.summary} aria-label="Итоги периода">
        <div className={styles.summaryCopy}>
          <span>План и результат</span>
          <h3>{report.completed} завершено за период</h3>
          <p>
            Из {report.planned} запланированных задач выполнено{" "}
            {report.plannedDone}. Осталось {report.plannedOpen}.
          </p>
        </div>
        <div className={styles.completion}>
          <svg className={styles.ring} aria-hidden viewBox="0 0 120 120">
            <circle className={styles.ringTrack} cx="60" cy="60" r="52" />
            <circle
              className={styles.ringFill}
              cx="60"
              cy="60"
              pathLength="100"
              r="52"
              strokeDasharray={`${String(completion)} 100`}
            />
          </svg>
          <strong>
            {report.planned === 0
              ? "—"
              : `${String(Math.round((report.plannedDone / report.planned) * 100))}%`}
          </strong>
          <span>плана выполнено</span>
        </div>
      </section>
      <p className={styles.note}>
        Цифры пересчитываются по текущему состоянию задач и целей. Это не
        сохранённый отчёт о прошлом. В план входят выбранные даты, события и
        напоминания без другого плана; для недели и месяца — также задачи без
        дня, назначенные на пересекающие период календарные недели.
      </p>
      <dl className={styles.list}>
        {rows.map(([label, count]) => (
          <div key={label} className={styles.row}>
            <dt>{label}</dt>
            <dd>{count}</dd>
          </div>
        ))}
      </dl>
      <section
        className={styles.activity}
        aria-label="Завершённые задачи по дням"
      >
        <header className={styles.activityHead}>
          <div>
            <span>Динамика</span>
            <h2>Завершённые задачи</h2>
          </div>
          <strong>{report.completed}</strong>
        </header>
        <div className={styles.chartScroll}>
          <ol className={styles.chart}>
            {activity.map(({ day, count }) => (
              <li
                key={day}
                className={styles.barColumn}
                aria-label={`${dayLabel(day)}: ${String(count)}`}
                title={`${dayLabel(day)}: ${String(count)}`}
              >
                <span className={styles.barValue}>
                  {count > 0 ? count : ""}
                </span>
                <div className={styles.barTrack}>
                  <span
                    className={count > 0 ? styles.barFill : styles.barEmpty}
                    style={{
                      height:
                        count === 0
                          ? "2px"
                          : `${String((count / maximum) * 100)}%`,
                    }}
                  />
                </div>
                <time dateTime={day}>{day.slice(8)}</time>
              </li>
            ))}
          </ol>
        </div>
        {report.completed === 0 && (
          <p className={styles.emptyActivity}>
            За этот период завершённых задач нет.
          </p>
        )}
      </section>
    </>
  );
}
const PERIODS: readonly { id: ReportPeriod; label: string }[] = [
  { id: "day", label: "День" },
  { id: "week", label: "Неделя" },
  { id: "month", label: "Месяц" },
];

function dailyCompletions(
  tasks: readonly Pick<Task, "status" | "doneAt">[],
  from: Day,
  to: Day,
) {
  const counts = new Map<Day, number>();
  for (const task of tasks) {
    if (task.status !== "done" || task.doneAt === null) {
      continue;
    }
    const day = moscowDay(new Date(task.doneAt));
    if (day >= from && day <= to) {
      counts.set(day, (counts.get(day) ?? 0) + 1);
    }
  }
  const days = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    days.push({ day, count: counts.get(day) ?? 0 });
  }
  return days;
}

export const onlyForTesting = { dailyCompletions };
