import { type JSX, useEffect, useState } from "react";

import * as api from "#src/api/client.ts";
import type { Day, JournalEntry } from "#src/domain/model.ts";
import {
  addDays,
  dayLabelFull,
  daysBetween,
  monthEnd,
  monthStart,
  moscowDay,
  weekStart,
} from "#src/domain/time.ts";
import { Failure, Loading } from "#src/ui/State.tsx";

import styles from "./Journal.module.scss";

export function JournalOverview({
  anchor,
  mode,
  onOpenDay,
}: {
  anchor: Day;
  mode: "week" | "month";
  onOpenDay: (day: Day) => void;
}): JSX.Element {
  const days = overviewDays(anchor, mode);
  const start = days[0] ?? anchor;
  const end = days.at(-1) ?? anchor;
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);
  const [failure, setFailure] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    void api
      .journal(start, end)
      .then((fresh) => {
        if (alive) {
          setEntries(fresh);
          setFailure("");
        }
      })
      .catch((error: unknown) => {
        if (alive) {
          setFailure(
            error instanceof Error ? error.message : "нет связи с сервером",
          );
        }
      });
    return () => {
      alive = false;
    };
  }, [start, end, retry]);
  const today = moscowDay();
  return (
    <div className={styles.overview}>
      <p className={styles.overviewHint}>
        Выберите день, чтобы прочитать или добавить записи.
      </p>
      {failure !== "" && (
        <Failure
          text={`Не удалось загрузить записи: ${failure}`}
          onRetry={() => {
            setRetry((n) => n + 1);
          }}
        />
      )}
      {entries === null && failure === "" && <Loading rows={1} />}
      <div className={styles.weekdays} aria-hidden="true">
        {["пн", "вт", "ср", "чт", "пт", "сб", "вс"].map((weekday) => (
          <span key={weekday}>{weekday}</span>
        ))}
      </div>
      <div
        className={styles.grid}
        aria-label={mode === "month" ? "Записи за месяц" : "Записи за неделю"}
      >
        {days.map((day) => {
          const count =
            entries?.filter((entry) => entry.day === day).length ?? 0;
          const outside =
            mode === "month" && day.slice(0, 7) !== anchor.slice(0, 7);
          const status =
            entries === null
              ? "записи ещё не загружены"
              : count === 0
                ? "нет записей"
                : `записей: ${String(count)}`;
          const cls = [
            styles.day,
            outside ? styles._outside : "",
            day === today ? styles._today : "",
            count > 0 ? styles._recorded : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <button
              key={day}
              className={cls}
              aria-current={day === today ? "date" : undefined}
              aria-label={`${dayLabelFull(day)} — ${status}`}
              type="button"
              onClick={() => {
                onOpenDay(day);
              }}
            >
              <span className={styles.dayNumber}>{Number(day.slice(8))}</span>
              {count > 0 && (
                <span className={styles.dayCount}>
                  <span className={styles.dot} />
                  {count}
                  <span className={styles.countLabel}>
                    {" "}
                    {entryLabel(count)}
                  </span>
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className={styles.legend}>
        <span className={styles.dot} />
        Дни с записями
      </div>
    </div>
  );
}

function overviewDays(anchor: Day, mode: "week" | "month"): Day[] {
  const start = weekStart(mode === "month" ? monthStart(anchor) : anchor);
  const end =
    mode === "month"
      ? addDays(weekStart(monthEnd(anchor)), 6)
      : addDays(start, 6);
  return Array.from({ length: daysBetween(start, end) + 1 }, (_, index) =>
    addDays(start, index),
  );
}

function entryLabel(count: number): string {
  const last = count % 10;
  const pair = count % 100;
  return pair >= 11 && pair <= 14
    ? "записей"
    : last === 1
      ? "запись"
      : last >= 2 && last <= 4
        ? "записи"
        : "записей";
}

export const onlyForTesting = { overviewDays };
