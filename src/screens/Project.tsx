import { type JSX, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import type { Day, Project as ProjectModel, Task } from "#src/domain/model.ts";
import { addDays, weekLabel, weekStart } from "#src/domain/time.ts";
import { planEligible, usePlanning } from "#src/store/planning.tsx";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { Button } from "#src/ui/Button.tsx";
import { DateField } from "#src/ui/DateField.tsx";
import { PageHead } from "#src/ui/PageHead.tsx";
import { Pick } from "#src/ui/Pick.tsx";
import { Progress } from "#src/ui/Progress.tsx";
import { ProjectDot } from "#src/ui/ProjectTag.tsx";
import { Empty } from "#src/ui/State.tsx";
import { IconArrowLeft, IconArrowRight, IconTrash } from "#src/ui/icon.tsx";

import styles from "./Project.module.scss";
import { ContextDrop, ProjectContextBlock } from "./ProjectContext.tsx";
import { QuickAdd } from "./QuickAdd.tsx";
import { TaskCard } from "./TaskCard.tsx";
import { TaskRow } from "./TaskRow.tsx";

export function Project(): JSX.Element {
  const { id } = useParams();
  const { projects, tasks, contexts, today } = useSnapshot();
  const project = projects.find((p) => p.id === id);
  const [openId, setOpenId] = useState<string | null>(null);
  const [tab, setTab] = useState("tasks");
  const [week, setWeek] = useState(() => weekStart(today));

  if (project === undefined) {
    return (
      <Empty
        action={
          <Link className={styles.back} to="/projects">
            Ко всем проектам
          </Link>
        }
        hint="Возможно, он удалён."
        title="Проект не найден"
      />
    );
  }

  const own = tasks.filter((t) => t.projectId === project.id);
  const inWeek = own.filter((task) => taskWeek(task) === week);
  const loose = own.filter(
    (task) => taskWeek(task) === null && task.sprintId === null,
  );
  const unresolved = own.filter(
    (task) => taskWeek(task) === null && task.sprintId !== null,
  );
  const open = own.find((t) => t.id === openId);
  const done = own.filter((task) => task.status === "done").length;
  const materialCount = contexts.filter(
    (context) => context.projectId === project.id,
  ).length;
  const tabs = [
    { id: "tasks", label: "Задачи", count: own.length },
    { id: "goal", label: "Цель проекта" },
    { id: "materials", label: "Материалы", count: materialCount },
  ];

  return (
    // Файлы бросают на экран целиком, а не в узкую зону: человек тащит файл туда, где
    // работает, а не туда, где для него нарисована рамка.
    <ContextDrop projectId={project.id}>
      <Head key={project.id} project={project} />
      <div className={styles.tabs} aria-label="Разделы проекта" role="tablist">
        {tabs.map((item, index) => (
          <button
            key={item.id}
            id={`project-tab-${item.id}`}
            aria-controls={`project-panel-${item.id}`}
            aria-selected={tab === item.id}
            role="tab"
            tabIndex={tab === item.id ? 0 : -1}
            type="button"
            onClick={() => {
              setTab(item.id);
            }}
            onKeyDown={(event) => {
              let next: number;
              if (event.key === "ArrowRight") {
                next = (index + 1) % tabs.length;
              } else if (event.key === "ArrowLeft") {
                next = (index + tabs.length - 1) % tabs.length;
              } else if (event.key === "Home") {
                next = 0;
              } else if (event.key === "End") {
                next = tabs.length - 1;
              } else {
                return;
              }
              event.preventDefault();
              const target = tabs.at(next);
              if (target !== undefined) {
                setTab(target.id);
                event.currentTarget.parentElement
                  ?.querySelectorAll("button")
                  .item(next)
                  .focus();
              }
            }}
          >
            {item.label}
            {item.count !== undefined && <span>{item.count}</span>}
          </button>
        ))}
      </div>
      <section
        id="project-panel-tasks"
        aria-labelledby="project-tab-tasks"
        hidden={tab !== "tasks"}
        role="tabpanel"
      >
        <div className={styles.layout}>
          <div className={styles.mainColumn}>
            <section className={styles.block}>
              <div className={styles.blockHead}>
                <GroupPick tasks={inWeek} what="всю неделю" />
                <button
                  className={styles.weekStep}
                  aria-label="Предыдущая неделя проекта"
                  type="button"
                  onClick={() => {
                    setWeek(addDays(week, -7));
                  }}
                >
                  <IconArrowLeft />
                </button>
                <span className={styles.blockTitle}>{weekLabel(week)}</span>
                <button
                  className={styles.weekStep}
                  aria-label="Следующая неделя проекта"
                  type="button"
                  onClick={() => {
                    setWeek(addDays(week, 7));
                  }}
                >
                  <IconArrowRight />
                </button>
                <button
                  className={styles.weekToday}
                  type="button"
                  onClick={() => {
                    setWeek(weekStart(today));
                  }}
                >
                  Эта неделя
                </button>
                <Progress done={doneCount(inWeek)} total={inWeek.length} />
              </div>
              <DateField
                title="Неделя проекта"
                value={week}
                onChange={(day) => {
                  if (day !== null) {
                    setWeek(weekStart(day));
                  }
                }}
              />
              {inWeek.length === 0 && (
                <p className={styles.completedEmpty}>На эту неделю задач нет</p>
              )}
              <CompletedRows
                tasks={inWeek.filter(
                  (task) => task.plannedFor !== null || task.eventOn !== null,
                )}
                onOpen={setOpenId}
              />
              <div className={styles.blockHead}>
                <span className={styles.blockTitle}>Без дня</span>
              </div>
              <CompletedRows
                tasks={inWeek.filter(
                  (task) => task.plannedFor === null && task.eventOn === null,
                )}
                onOpen={setOpenId}
              />
              <div className={styles.adder}>
                <QuickAdd
                  fixedProjectId={project.id}
                  placeholder="Новая задача без дня на эту неделю"
                  plannedFor={null}
                  plannedWeek={week}
                />
              </div>
            </section>

            <section className={styles.block}>
              <div className={styles.blockHead}>
                <GroupPick tasks={loose} what="всё без срока" />
                <span className={styles.blockTitle}>Без срока</span>
                <span className={styles.blockNote}>{loose.length}</span>
              </div>
              <CompletedRows tasks={loose} onOpen={setOpenId} />
              <div className={styles.adder}>
                <QuickAdd
                  fixedProjectId={project.id}
                  placeholder="Новая задача без срока"
                  plannedFor={null}
                />
              </div>
            </section>

            {unresolved.length > 0 && (
              <section className={styles.block}>
                <div className={styles.blockHead}>
                  <span className={styles.blockTitle}>
                    Нужно выбрать неделю
                  </span>
                </div>
                <p className={styles.completedEmpty}>
                  У старого спринта неоднозначные границы. Исходная связь
                  сохранена; откройте задачу и назначьте неделю.
                </p>
                <CompletedRows tasks={unresolved} onOpen={setOpenId} />
              </section>
            )}
          </div>
          <aside className={styles.sidebar}>
            <section className={styles.summaryCard}>
              <h2>Цель проекта</h2>
              <p>
                {project.note ||
                  "Опишите, к чему хотите прийти в этом проекте."}
              </p>
              <button
                type="button"
                onClick={() => {
                  setTab("goal");
                }}
              >
                Открыть цель →
              </button>
            </section>
            <section className={styles.summaryCard}>
              <h2>Общий прогресс</h2>
              <strong className={styles.overall}>
                {own.length === 0 ? 0 : Math.round((done / own.length) * 100)}%
              </strong>
              <p>
                {done} из {own.length} задач завершено
              </p>
              <div className={styles.meter}>
                <span
                  className={styles.meterFill}
                  style={{
                    width: `${String(own.length === 0 ? 0 : (done / own.length) * 100)}%`,
                  }}
                />
              </div>
            </section>
            <section className={styles.summaryCard}>
              <h2>Материалы</h2>
              <p>Файлы и таблицы: {materialCount}</p>
              <button
                type="button"
                onClick={() => {
                  setTab("materials");
                }}
              >
                Открыть материалы →
              </button>
            </section>
          </aside>
        </div>
      </section>
      <section
        id="project-panel-goal"
        aria-labelledby="project-tab-goal"
        hidden={tab !== "goal"}
        role="tabpanel"
      >
        <GoalNote key={project.id} project={project} />
      </section>
      <section
        id="project-panel-materials"
        aria-labelledby="project-tab-materials"
        hidden={tab !== "materials"}
        role="tabpanel"
      >
        <ProjectContextBlock
          key={`context-${project.id}`}
          expanded
          projectId={project.id}
        />
      </section>

      {open !== undefined && (
        <TaskCard
          key={open.id}
          task={open}
          onClose={() => {
            setOpenId(null);
          }}
        />
      )}
    </ContextDrop>
  );
}

function Head({ project }: { project: ProjectModel }): JSX.Element {
  const { updateProject, deleteProject } = useStore();
  const navigate = useNavigate();
  const [name, setName] = useState(project.name);

  function onDelete(): void {
    const sure = window.confirm(
      `Удалить проект «${project.name}» со всеми задачами и логами?`,
    );
    if (!sure) {
      return;
    }
    void (async () => {
      await deleteProject(project.id);
      void navigate("/projects", { replace: true });
    })();
  }

  return (
    <>
      <Link className={styles.crumb} to="/projects">
        ← Проекты
      </Link>
      <PageHead
        actions={
          <>
            {!project.system && (
              <>
                <Button
                  onClick={() => {
                    void updateProject(project.id, {
                      archived: !project.archived,
                    });
                  }}
                >
                  {project.archived ? "Вернуть из архива" : "В архив"}
                </Button>
                <button
                  className={styles.drop}
                  aria-label="Удалить проект"
                  type="button"
                  onClick={onDelete}
                >
                  <IconTrash />
                </button>
              </>
            )}
          </>
        }
        hint={project.system ? "служебный проект" : undefined}
        title={
          <span className={styles.titleLine}>
            <ProjectDot id={project.id} muted={project.system} />
            {project.system ? (
              <span className={styles.titleFixed}>{project.name}</span>
            ) : (
              <input
                className={styles.titleInput}
                value={name}
                onBlur={() => {
                  const next = name.trim();
                  if (next.length > 0 && next !== project.name) {
                    void updateProject(project.id, { name: next });
                  } else {
                    setName(project.name);
                  }
                }}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            )}
          </span>
        }
      />
      {project.note !== "" && (
        <p className={styles.description}>{project.note}</p>
      )}
    </>
  );
}

function GoalNote({ project }: { project: ProjectModel }): JSX.Element {
  const { updateProject } = useStore();
  const [note, setNote] = useState(project.note);
  return (
    <section className={styles.goalCard}>
      <h2>Цель проекта</h2>
      <p className={styles.goalHint}>
        О чём этот проект и к какому результату вы хотите прийти.
      </p>
      <textarea
        className={styles.note}
        aria-label="Цель проекта"
        placeholder="Опишите цель проекта"
        rows={8}
        value={note}
        onBlur={() => {
          if (note !== project.note) {
            void updateProject(project.id, { note });
          }
        }}
        onChange={(event) => {
          setNote(event.target.value);
        }}
      />
    </section>
  );
}

function CompletedRows({
  tasks,
  onOpen,
}: {
  tasks: readonly Task[];
  onOpen: (id: string) => void;
}): JSX.Element {
  return (
    <div className={styles.completedRows}>
      {tasks.map((task) => (
        <TaskRow
          key={task.id}
          project={undefined}
          task={task}
          onOpen={() => {
            onOpen(task.id);
          }}
        />
      ))}
    </div>
  );
}

/**
 * Галочка группы позволяет выбрать несколько задач и отражает частичный выбор.
 */
function GroupPick({
  tasks,
  what,
}: {
  tasks: readonly Task[];
  /** Чем именно управляет галочка — подставляется в подсказку. */
  what: string;
}): JSX.Element | null {
  const planning = usePlanning();
  if (planning.goal === null) {
    return null;
  }

  const ids = tasks.filter(planEligible).map((t) => t.id);
  if (ids.length === 0) {
    return null;
  }
  const chosen = ids.filter((id) => planning.picked.has(id));
  const all = chosen.length === ids.length;

  return (
    <Pick
      checked={all}
      mixed={chosen.length > 0 && !all}
      title={all ? `Снять ${what}` : `Взять ${what}`}
      onToggle={() => {
        planning.pickMany(ids, !all);
      }}
    />
  );
}

function doneCount(tasks: readonly Task[]): number {
  return tasks.filter((t) => t.status === "done").length;
}

function taskWeek(task: Task): Day | null {
  const day = task.plannedFor ?? task.eventOn;
  return day == null ? (task.plannedWeek ?? null) : weekStart(day);
}

/** Закрытые задачи в архиве проекта: последние выполненные всегда сверху. */
function completedTasks(tasks: readonly Task[]): Task[] {
  return tasks
    .filter(closedTask)
    .slice()
    .sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? ""));
}

function closedTask(task: Task): boolean {
  return task.status === "done" || task.status === "killed";
}

export const onlyForTesting = { completedTasks, taskWeek };
