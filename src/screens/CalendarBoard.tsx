import {
  type DragEvent,
  type JSX,
  type SyntheticEvent,
  useRef,
  useState,
} from "react";

import type { Day, Project, Task } from "#src/domain/model.ts";
import { dayLabelFull } from "#src/domain/time.ts";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { Button } from "#src/ui/Button.tsx";
import { ProjectDot } from "#src/ui/ProjectTag.tsx";
import { Sheet } from "#src/ui/Sheet.tsx";
import { IconCheck, IconPlus } from "#src/ui/icon.tsx";

import styles from "./CalendarBoard.module.scss";
import { dayTasks } from "./CalendarDay.tsx";
import { RoutineDay } from "./RoutineDay.tsx";
import { TaskCard } from "./TaskCard.tsx";
import { calendarMove } from "./calendar-move.ts";

export function CalendarBoard({
  days,
  tasks,
  projects,
  currentMonth,
  projectId,
  onOpenDay,
}: {
  days: readonly Day[];
  tasks: readonly Task[];
  projects: readonly Project[];
  currentMonth?: string;
  projectId: string | null;
  onOpenDay: (day: Day) => void;
}): JSX.Element {
  const { today } = useSnapshot();
  const { updateTask } = useStore();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState<Day | null>(null);
  const [dragged, setDragged] = useState<{ id: string; from: Day } | null>(
    null,
  );
  const [dropDay, setDropDay] = useState<Day | null>(null);
  const open = tasks.find((task) => task.id === openId);
  const monthly = currentMonth !== undefined;

  function dragOver(event: DragEvent, day: Day): void {
    if (dragged === null) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropDay(day);
  }

  function drop(event: DragEvent, day: Day): void {
    event.preventDefault();
    setDropDay(null);
    const task = tasks.find((t) => t.id === dragged?.id);
    if (dragged !== null && task !== undefined) {
      const patch = calendarMove(task, dragged.from, day);
      if (patch !== null) {
        void updateTask(task.id, patch);
      }
    }
    setDragged(null);
  }

  return (
    <>
      <div className={`${styles.board} ${monthly ? styles._month : ""}`}>
        {monthly && (
          <div className={styles.weekdays}>
            {WEEKDAYS.map((day) => (
              <span key={day}>{day}</span>
            ))}
          </div>
        )}
        <div className={styles.grid}>
          {days.map((day, index) => {
            const outside = monthly && day.slice(0, 7) !== currentMonth;
            const classes = [
              styles.day,
              day === today ? styles._today : "",
              outside ? styles._outside : "",
              dropDay === day ? styles._drop : "",
            ].join(" ");
            return (
              <section
                key={day}
                className={classes}
                aria-label={dayLabelFull(day)}
                onDragLeave={(event) => {
                  if (
                    !event.currentTarget.contains(
                      event.relatedTarget instanceof Node
                        ? event.relatedTarget
                        : null,
                    )
                  ) {
                    setDropDay(null);
                  }
                }}
                onDragOver={(event) => {
                  dragOver(event, day);
                }}
                onDrop={(event) => {
                  drop(event, day);
                }}
              >
                <button
                  className={styles.dayHead}
                  aria-label={`Открыть ${dayLabelFull(day)}`}
                  type="button"
                  onClick={() => {
                    onOpenDay(day);
                  }}
                >
                  {!monthly && <span>{WEEKDAYS[index % 7]}</span>}
                  <strong>{Number(day.slice(-2))}</strong>
                </button>
                <div className={styles.tasks}>
                  {dayTasks(tasks, day)
                    .filter((task) => !task.routineId)
                    .map((task) => {
                      const project = projects.find(
                        (p) => p.id === task.projectId,
                      );
                      const closed =
                        task.status === "done" || task.status === "killed";
                      const taskClasses = [
                        styles.task,
                        closed ? styles._closed : "",
                        task.status === "done" ? styles._done : "",
                      ].join(" ");
                      const toggleLabel =
                        task.status === "done"
                          ? "Вернуть в работу"
                          : "Отметить выполненной";
                      const movable = [
                        task.plannedFor,
                        task.eventOn,
                        task.remindOn,
                      ].includes(day);
                      const time =
                        task.eventOn === day
                          ? task.eventTime
                          : task.remindOn === day
                            ? task.remindTime
                            : null;
                      return (
                        <article
                          key={task.id}
                          className={taskClasses}
                          draggable={movable}
                          title={
                            movable
                              ? "Перетащите на другой день или откройте для редактирования"
                              : undefined
                          }
                          onDragEnd={() => {
                            setDragged(null);
                            setDropDay(null);
                          }}
                          onDragStart={(event) => {
                            if (!movable) {
                              event.preventDefault();
                              return;
                            }
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", task.id);
                            setDragged({ id: task.id, from: day });
                          }}
                        >
                          <div className={styles.taskHead}>
                            {project !== undefined && (
                              <span className={styles.taskProject}>
                                <ProjectDot
                                  id={project.id}
                                  muted={project.system}
                                />
                                {project.name}
                              </span>
                            )}
                            <button
                              className={styles.taskDone}
                              aria-label={`${toggleLabel}: ${task.title}`}
                              aria-pressed={task.status === "done"}
                              disabled={task.status === "killed"}
                              draggable={false}
                              type="button"
                              onClick={() => {
                                void updateTask(task.id, {
                                  status:
                                    task.status === "done" ? "backlog" : "done",
                                });
                              }}
                              onDragStart={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                              }}
                            >
                              {task.status === "done" && <IconCheck />}
                            </button>
                          </div>
                          <button
                            className={styles.taskOpen}
                            aria-label={`Открыть задачу: ${task.title}`}
                            type="button"
                            onClick={() => {
                              setOpenId(task.id);
                            }}
                          >
                            {time !== null && (
                              <span className={styles.taskTime}>{time}</span>
                            )}
                            <strong className={styles.taskTitle}>
                              {task.title}
                            </strong>
                          </button>
                        </article>
                      );
                    })}
                </div>
                <RoutineDay day={day} projectId={projectId} />
                <button
                  className={styles.add}
                  aria-label={`Новая задача на ${dayLabelFull(day)}`}
                  type="button"
                  onClick={() => {
                    setAdding(day);
                  }}
                >
                  <IconPlus /> Добавить
                </button>
              </section>
            );
          })}
        </div>
      </div>
      {open !== undefined && (
        <TaskCard
          key={open.id}
          task={open}
          onClose={() => {
            setOpenId(null);
          }}
        />
      )}
      {adding !== null && (
        <NewDayTask
          key={adding}
          day={adding}
          projectId={projectId}
          projects={projects}
          onClose={() => {
            setAdding(null);
          }}
        />
      )}
    </>
  );
}

function NewDayTask({
  day,
  projectId,
  projects,
  onClose,
}: {
  day: Day;
  projectId: string | null;
  projects: readonly Project[];
  onClose: () => void;
}): JSX.Element {
  const { createTask } = useStore();
  const savingRef = useRef(false);
  const live = projects.filter((p) => !p.archived);
  const [chosen, setChosen] = useState(projectId ?? live.at(0)?.id ?? "");
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: SyntheticEvent): Promise<void> {
    event.preventDefault();
    if (savingRef.current || title.trim() === "" || chosen === "") {
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const task = await createTask({
      title: title.trim(),
      projectId: chosen,
      plannedFor: day,
    });
    savingRef.current = false;
    setSaving(false);
    if (task !== null) {
      onClose();
    }
  }

  return (
    <Sheet
      head={
        <h2 className={styles.formTitle}>Новая задача · {dayLabelFull(day)}</h2>
      }
      onClose={onClose}
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label>
          Название
          <input
            autoFocus
            disabled={saving}
            maxLength={400}
            required
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
          />
        </label>
        <label>
          Проект
          <select
            aria-label="Проект"
            disabled={saving}
            value={chosen}
            onChange={(event) => {
              setChosen(event.target.value);
            }}
          >
            {live.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        <Button
          disabled={saving || chosen === "" || title.trim() === ""}
          type="submit"
          variant="primary"
        >
          {saving ? "Сохранение" : "Добавить задачу"}
        </Button>
      </form>
    </Sheet>
  );
}

const WEEKDAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];
