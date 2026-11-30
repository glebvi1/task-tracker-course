import { type JSX, useCallback, useRef, useState } from "react";

import type { WeekPlan } from "#src/api/client.ts";
import type { Project, Task } from "#src/domain/model.ts";
import { dayLabel, weekLabel } from "#src/domain/time.ts";
import { type PlanChanges, usePlanning } from "#src/store/planning.tsx";
import { useSnapshot } from "#src/store/store.tsx";
import { Button } from "#src/ui/Button.tsx";
import { ProjectDot } from "#src/ui/ProjectTag.tsx";
import { Failure } from "#src/ui/State.tsx";
import { useDismiss } from "#src/ui/dismiss.ts";
import { IconChevronDown } from "#src/ui/icon.tsx";

import styles from "./PlanningSummary.module.scss";

// Последний экран перед записью. Для недели это уже не список выбранного, а предпросмотр
// РАЗНИЦЫ: с тех пор как вход предзаполняется составом недели, подтверждение и добавляет, и
// вынимает — и вторая половина обязана быть видна, иначе изъятие происходило бы молча.
//
// Порядок секций — добавится, уберётся, остаётся: у изъятия своя строка наверху, а не внутри
// проектной группы между двумя добавлениями, потому что именно из-за него нажимают «Отмена».
export function PlanningSummary(): JSX.Element {
  const { projects } = useSnapshot();
  const planning = usePlanning();
  const { goal, day, week, changes, busy } = planning;
  const sheetRef = useRef<HTMLDivElement>(null);
  const [keepOpen, setKeepOpen] = useState(false);

  const close = useCallback(() => {
    if (!busy) {
      planning.closeSummary();
    }
  }, [busy, planning]);
  useDismiss(sheetRef, true, close);

  const dirty = changes.add.length + changes.drop.length > 0;
  const total = changes.keep.length + changes.add.length;

  return (
    <div className={styles.root}>
      <div className={styles.backdrop} />
      <div ref={sheetRef} className={styles.sheet} aria-modal role="dialog">
        <header className={styles.head}>
          <h2 className={styles.title}>
            {goal === "week" ? "Что изменится в неделе" : "Итог планирования"}
          </h2>
          <p className={styles.target}>
            {goal === "day"
              ? `на ${dayLabel(day)} — задачи получат отметку дня`
              : `неделя ${weekLabel(week)}`}
          </p>
          {goal === "week" && (
            <p className={styles.effect}>{effect(changes)}</p>
          )}
        </header>

        <div className={styles.body}>
          {planning.failure !== null && <Failure text={planning.failure} />}
          {goal === "week" && planning.savedPlan !== null && (
            <OriginalPlan plan={planning.savedPlan} />
          )}
          {goal === "day" ? (
            <ByProject projects={projects} tasks={changes.add} />
          ) : (
            <>
              {!dirty && (
                <span className={styles.blank}>
                  Состав недели останется прежним
                </span>
              )}
              <Change
                projects={projects}
                sign="+"
                tasks={changes.add}
                title="Добавится"
                tone={styles._add}
              />
              <Change
                projects={projects}
                sign="−"
                tasks={changes.drop}
                title="Уберётся"
                tone={styles._drop}
              />
              {changes.keep.length > 0 && (
                <section
                  className={
                    keepOpen ? `${styles.keep} ${styles._open}` : styles.keep
                  }
                >
                  {/* Свёрнута по умолчанию: двадцать серых строк похоронили бы те две, ради
                      которых сводку открыли. Но и убрать их нельзя — без знаменателя дельта
                      «+3 −1» висит в воздухе, а это ровно та дезориентация, с которой всё
                      началось. */}
                  <button
                    className={styles.keepHead}
                    type="button"
                    onClick={() => {
                      setKeepOpen(!keepOpen);
                    }}
                  >
                    Остаётся в неделе
                    <span className={styles.changeCount}>
                      {changes.keep.length}
                    </span>
                    <span className={styles.caret}>
                      <IconChevronDown />
                    </span>
                  </button>
                  {keepOpen && (
                    <ByProject projects={projects} tasks={changes.keep} />
                  )}
                </section>
              )}
            </>
          )}
        </div>

        <footer className={styles.foot}>
          {/* Через двоеточие, а не фразой: «в 1 проектах» требовало бы склонения по числу,
              а ради подписи в подвале это лишняя механика. */}
          <span className={styles.total}>
            {goal === "week" ? weekTotals(changes, total) : plainTotal(changes)}
          </span>
          <Button disabled={busy} variant="ghost" onClick={close}>
            Отмена
          </Button>
          <Button
            disabled={busy || (goal === "day" && !dirty)}
            variant="primary"
            onClick={() => {
              void planning.confirm();
            }}
          >
            {busy ? "Применяем" : "Подтвердить"}
          </Button>
        </footer>
      </div>
    </div>
  );
}

function OriginalPlan({ plan }: { plan: WeekPlan }): JSX.Element {
  if (plan.initial === null) {
    return (
      <p className={styles.effect}>
        Первое подтверждение сохранит первоначальный план, в том числе пустой.
      </p>
    );
  }
  return (
    <details>
      <summary>
        Первоначальный план: {plan.initial.length} · текущий:{" "}
        {plan.current.length}
      </summary>
      {plan.initial.length === 0 ? (
        <p>Подтверждён пустой первоначальный план</p>
      ) : (
        <ul>
          {plan.initial.map((task) => (
            <li key={task.id}>{task.title}</li>
          ))}
        </ul>
      )}
      <p>Первоначальный план сохраняется после изменений.</p>
      <h3>Текущий план</h3>
      {plan.current.length === 0 ? (
        <p>В текущем плане нет задач</p>
      ) : (
        <ul>
          {plan.current.map((task) => (
            <li key={task.id}>{task.title}</li>
          ))}
        </ul>
      )}
    </details>
  );
}

export const onlyForTesting = { OriginalPlan };

/**
 * Подвал считает изменение, а не выбор: выбор сам по себе больше не новость. Третье число —
 * результирующий состав, и оно обязано совпасть со счётчиком в панели.
 */
function weekTotals(changes: PlanChanges, total: number): string {
  const add = String(changes.add.length);
  const drop = String(changes.drop.length);
  return `добавится: ${add} · уберётся: ${drop} · в неделе станет: ${String(total)}`;
}

function plainTotal(changes: PlanChanges): string {
  return `задач: ${String(changes.add.length)}`;
}

/**
 * Что именно сделает подтверждение — фразой. Называть изъятие, когда его нет, — шум; молчать
 * о нём, когда оно есть, — та самая тихая правка, ради предотвращения которой сводка и живёт.
 */
function effect(changes: PlanChanges): string {
  if (changes.add.length > 0 && changes.drop.length > 0) {
    return "выбранные задачи войдут в неделю, снятые останутся без недели";
  }
  if (changes.drop.length > 0) {
    return "задачи останутся в своих проектах без недели";
  }
  return "задачи войдут в выбранную календарную неделю";
}

/**
 * Секция изменения. Группировки по проектам внутри нет намеренно: добавление и изъятие по
 * устройству короткие, и заголовок проекта над одной строкой был бы чистой рамкой — проект
 * здесь несёт точка в самой строке.
 */
function Change({
  title,
  sign,
  tone,
  tasks,
  projects,
}: {
  title: string;
  sign: string;
  tone: string;
  tasks: readonly Task[];
  projects: readonly Project[];
}): JSX.Element | null {
  if (tasks.length === 0) {
    return null;
  }
  return (
    <section className={`${styles.change} ${tone}`}>
      <div className={styles.changeHead}>
        {title}
        <span className={styles.changeCount}>{tasks.length}</span>
      </div>
      {tasks.map((task) => (
        <div key={task.id} className={styles.row}>
          <span className={styles.sign}>{sign}</span>
          <ProjectDot
            id={task.projectId}
            muted={projects.some((p) => p.id === task.projectId && p.system)}
          />
          <span className={styles.rowTitle}>{task.title}</span>
        </div>
      ))}
    </section>
  );
}

/** Длинный список — по проектам: иначе двадцать строк дают радугу из цветных точек. */
function ByProject({
  tasks,
  projects,
}: {
  tasks: readonly Task[];
  projects: readonly Project[];
}): JSX.Element {
  const groups = projects
    .map((project) => ({
      project,
      tasks: tasks.filter((t) => t.projectId === project.id),
    }))
    .filter((g) => g.tasks.length > 0);

  return (
    <>
      {groups.map((g) => (
        <Group key={g.project.id} project={g.project} tasks={g.tasks} />
      ))}
    </>
  );
}

function Group({
  project,
  tasks,
}: {
  project: Project;
  tasks: readonly Task[];
}): JSX.Element {
  return (
    <section className={styles.group}>
      <div className={styles.groupHead}>
        <ProjectDot id={project.id} muted={project.system} />
        <span className={styles.groupName}>{project.name}</span>
        <span className={styles.groupCount}>{tasks.length}</span>
      </div>
      <ul className={styles.list}>
        {tasks.map((t) => (
          <li key={t.id} className={styles.item}>
            {t.title}
          </li>
        ))}
      </ul>
    </section>
  );
}
