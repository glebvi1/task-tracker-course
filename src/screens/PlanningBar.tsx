import type { JSX } from "react";

import type { Day } from "#src/domain/model.ts";
import { addDays, dayLabel, daysBetween, weekLabel } from "#src/domain/time.ts";
import { usePlanning } from "#src/store/planning.tsx";
import { useSnapshot } from "#src/store/store.tsx";
import { Button } from "#src/ui/Button.tsx";
import { IconArrowLeft, IconArrowRight, IconPlan } from "#src/ui/icon.tsx";

import { PlanTally } from "./PlanTally.tsx";
import styles from "./PlanningBar.module.scss";
import { PlanningSummary } from "./PlanningSummary.tsx";

// Панель режима планирования — она же его выключатель. **В покое её нет вовсе**: включают
// планирование раз в неделю, а панель висела бы над списком задач каждый день, и владелец
// просил убрать её с глаз. Вход в режим переехал в окно настроек.
//
// Включённый режим панель показывает всюду и липко: пока выбор идёт, его должно быть видно
// и чем завершить — тоже, иначе выбор нельзя было бы закончить, случайно уйдя на другой экран.
export function PlanningBar(): JSX.Element | null {
  const { today, tomorrow } = useSnapshot();
  const planning = usePlanning();
  const { goal, picked, day, week, changes, summary } = planning;

  if (goal === null) {
    return null;
  }

  const ahead = Math.floor(daysBetween(today, week) / 7);

  return (
    <>
      <div className={`${styles.root} ${styles._on}`}>
        <span className={styles.icon}>
          <IconPlan />
        </span>
        <div className={styles.text}>
          <span className={styles.goal}>
            {goal === "week" ? "Неделя" : "День"}
          </span>
          {goal === "day" && (
            <span className={styles.target}>{dayLabel(day)}</span>
          )}
          <span className={styles.hint}>{hint(goal, changes.keep.length)}</span>
          {goal === "week" && planning.savedPlan !== null && (
            <span className={styles.target}>
              {planning.savedPlan.confirmedAt === null
                ? "Первоначальный план не подтверждён"
                : [
                    `Первоначально: ${String(planning.savedPlan.initial?.length ?? 0)}`,
                    `сейчас: ${String(planning.savedPlan.current.length)}`,
                  ].join(" · ")}
            </span>
          )}
        </div>

        {goal === "week" && (
          <>
            <div className={styles.weekPick}>
              <button
                className={styles.step}
                aria-label="Предыдущая неделя"
                type="button"
                onClick={() => {
                  planning.chooseWeek(addDays(week, -7));
                }}
              >
                <IconArrowLeft />
              </button>
              <span className={styles.weekLabel}>{weekLabel(week)}</span>
              <button
                className={styles.step}
                aria-label="Следующая неделя"
                type="button"
                onClick={() => {
                  planning.chooseWeek(addDays(week, 7));
                }}
              >
                <IconArrowRight />
              </button>
            </div>
            <span className={styles.rel}>{weekRel(ahead)}</span>
          </>
        )}

        {goal === "day" && (
          <div className={styles.days}>
            <DayPick
              current={day}
              day={tomorrow}
              label="Завтра"
              onPick={planning.chooseDay}
            />
            <DayPick
              current={day}
              day={today}
              label="Сегодня"
              onPick={planning.chooseDay}
            />
          </div>
        )}

        {goal === "week" ? (
          <PlanTally changes={changes} />
        ) : (
          <span className={styles.count}>выбрано {picked.size}</span>
        )}

        <div className={styles.actions}>
          <Button
            disabled={planning.busy || (goal === "day" && picked.size === 0)}
            variant="primary"
            onClick={planning.openSummary}
          >
            Закончить планирование
          </Button>
          <Button variant="ghost" onClick={planning.stop}>
            Отмена
          </Button>
        </div>
      </div>

      {summary && <PlanningSummary />}
    </>
  );
}

/**
 * Слово-ориентир рядом с датой. «27 июля — 2 августа» само по себе не отвечает на вопрос
 * «это следующая или через одну», а ошибиться неделей достаточно один раз, чтобы завести
 * спринт не там. Словами, а не «+2»: цифра со знаком в шести сантиметрах от дельты «+3 −1»
 * прочиталась бы как ещё одна дельта.
 */
const AHEAD = [
  "эта",
  "следующая",
  "через 2 недели",
  "через 3 недели",
  "через 4 недели",
];

function weekRel(ahead: number): string {
  return AHEAD[ahead] ?? "";
}

/**
 * Подсказка объясняет то, что сейчас неочевидно. В пустой неделе это как отмечать, в уже
 * собранной — почему галочки стоят сами и чем теперь грозит их снятие: до этой доработки
 * снять галочку было безобидно, теперь это запись на сервер.
 */
function hint(goal: "week" | "day", inWeek: number): string {
  if (goal === "week" && inWeek > 0) {
    return `в неделе уже ${String(inWeek)} — они отмечены; снимите галочку, чтобы вынуть`;
  }
  return "отмечайте задачи кружком слева — на группе выбираются все задачи";
}

function DayPick({
  day,
  current,
  label,
  onPick,
}: {
  day: Day;
  current: Day;
  label: string;
  onPick: (day: Day) => void;
}): JSX.Element {
  return (
    <button
      className={day === current ? `${styles.day} ${styles._on}` : styles.day}
      type="button"
      onClick={() => {
        onPick(day);
      }}
    >
      {label}
    </button>
  );
}
