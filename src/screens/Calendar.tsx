import { type JSX, useCallback, useEffect, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";

import type { Day } from "#src/domain/model.ts";
import {
  addDays,
  addMonths,
  addYears,
  dayLabelFull,
  isDay,
  moscowDay,
  monthLabel,
  weekLabel,
  weekStart,
  yearLabel,
} from "#src/domain/time.ts";
import { useSnapshot } from "#src/store/store.tsx";
import { PageHead } from "#src/ui/PageHead.tsx";
import { ProjectDot } from "#src/ui/ProjectTag.tsx";
import { typing } from "#src/ui/dismiss.ts";
import { IconArrowLeft, IconArrowRight } from "#src/ui/icon.tsx";

import styles from "./Calendar.module.scss";
import { CalendarDay } from "./CalendarDay.tsx";
import { CalendarMonth } from "./CalendarMonth.tsx";
import { CalendarWeek } from "./CalendarWeek.tsx";
import { CalendarYear } from "./CalendarYear.tsx";

// Календарь-обзор: «зашёл и вижу свою неделю» — по умолчанию открывается текущая неделя, месяц и
// год — переключателем. Период лежит в адресе (`/calendar/week/2026-07-01`), а не в состоянии
// экрана, — иначе «назад» в браузере уводило бы из раздела вместо возврата на прошлый период.
export function Calendar(): JSX.Element {
  const params = useParams();
  const today = moscowDay();

  // Режим ищем в списке, а не проверяем предикатом: так его тип доказывает TypeScript.
  const mode = MODES.find((m) => m.value === params.mode)?.value;
  const { anchor } = params;

  if (mode === undefined || anchor === undefined || !isDay(anchor)) {
    return <Navigate replace to={`/calendar/week/${weekStart(today)}`} />;
  }
  return <View anchor={anchor} mode={mode} />;
}

type Mode = "day" | "week" | "month" | "year";

const MODES: readonly { value: Mode; label: string }[] = [
  { value: "day", label: "День" },
  { value: "week", label: "Неделя" },
  { value: "month", label: "Месяц" },
  { value: "year", label: "Год" },
];

function View({ mode, anchor }: { mode: Mode; anchor: Day }): JSX.Element {
  const { projects } = useSnapshot();
  const [projectId, setProjectId] = useState<string | null>(null);
  const today = moscowDay();
  const navigate = useNavigate();
  const openDay = useCallback(
    (day: Day) => {
      void navigate(`/calendar/day/${day}`);
    },
    [navigate],
  );

  // Клавиши периода: стрелки листают, `Home` возвращает к сегодня. Это единственный
  // раздел, где листают подряд, и тянуться мышью к стрелке на каждый шаг слишком дорого.
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        typing(e.target) ||
        (e.target instanceof HTMLElement &&
          (e.target.tagName === "SELECT" ||
            e.target.closest('[role="dialog"]') !== null))
      ) {
        return;
      }
      const next =
        e.key === "ArrowLeft"
          ? step(mode, anchor, -1)
          : e.key === "ArrowRight"
            ? step(mode, anchor, 1)
            : e.key === "Home"
              ? today
              : null;
      if (next === null) {
        return;
      }
      e.preventDefault();
      void navigate(`/calendar/${mode}/${next}`);
    }

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [mode, anchor, today, navigate]);

  return (
    <>
      <PageHead hint="Ваши планы в одном месте" title="Календарь" />
      <div className={styles.bar}>
        <div className={styles.period}>
          <button
            className={styles.step}
            aria-label="Предыдущий период"
            type="button"
            onClick={() => {
              void navigate(`/calendar/${mode}/${step(mode, anchor, -1)}`);
            }}
          >
            <IconArrowLeft />
          </button>
          <span className={styles.label}>{label(mode, anchor)}</span>
          <button
            className={styles.step}
            aria-label="Следующий период"
            type="button"
            onClick={() => {
              void navigate(`/calendar/${mode}/${step(mode, anchor, 1)}`);
            }}
          >
            <IconArrowRight />
          </button>
        </div>

        <button
          className={styles.today}
          disabled={anchor === today}
          type="button"
          onClick={() => {
            void navigate(`/calendar/${mode}/${today}`);
          }}
        >
          Сегодня
        </button>

        {/* Режим меняется, а день остаётся: из месяца в неделю переходят, чтобы разглядеть
            тот же отрезок ближе, а не чтобы попасть в другой. */}
        <div className={styles.modes}>
          {MODES.map((m) => (
            <button
              key={m.value}
              className={
                m.value === mode ? `${styles.mode} ${styles._on}` : styles.mode
              }
              type="button"
              onClick={() => {
                void navigate(`/calendar/${m.value}/${anchor}`);
              }}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {(mode === "week" || mode === "month") && (
        <div
          className={styles.filters}
          aria-label="Проекты календаря"
          role="toolbar"
        >
          <button
            className={`${styles.filter} ${projectId === null ? styles._on : ""}`}
            aria-pressed={projectId === null}
            type="button"
            onClick={() => {
              setProjectId(null);
            }}
          >
            Все проекты
          </button>
          {projects
            .filter((project) => !project.archived)
            .map((project) => (
              <button
                key={project.id}
                className={`${styles.filter} ${projectId === project.id ? styles._on : ""}`}
                aria-pressed={projectId === project.id}
                type="button"
                onClick={() => {
                  setProjectId(project.id);
                }}
              >
                <ProjectDot id={project.id} muted={project.system} />
                {project.name}
              </button>
            ))}
        </div>
      )}

      {mode === "month" && (
        <CalendarMonth
          anchor={anchor}
          projectId={projectId}
          onOpenDay={openDay}
        />
      )}
      {mode === "year" && <CalendarYear anchor={anchor} />}
      {mode === "week" && (
        <CalendarWeek
          anchor={anchor}
          projectId={projectId}
          onOpenDay={openDay}
        />
      )}
      {mode === "day" && <CalendarDay day={anchor} />}
    </>
  );
}

// ─── Период ────────────────────────────────────────────────────────────────────

function step(mode: Mode, anchor: Day, direction: number): Day {
  if (mode === "day") {
    return addDays(anchor, direction);
  }
  if (mode === "week") {
    return addDays(weekStart(anchor), 7 * direction);
  }
  if (mode === "year") {
    return addYears(anchor, direction);
  }
  return addMonths(anchor, direction);
}

function label(mode: Mode, anchor: Day): string {
  if (mode === "day") {
    return dayLabelFull(anchor);
  }
  if (mode === "week") {
    return weekLabel(anchor);
  }
  if (mode === "year") {
    return yearLabel(anchor);
  }
  return monthLabel(anchor);
}
