import {
  type JSX,
  type KeyboardEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";

import type { Day, Task, TaskStatus } from "#src/domain/model.ts";
import { weekLabel, weekStart } from "#src/domain/time.ts";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { Button } from "#src/ui/Button.tsx";
import { DateField } from "#src/ui/DateField.tsx";
import { InlineText } from "#src/ui/InlineText.tsx";
import { ProjectDot } from "#src/ui/ProjectTag.tsx";
import { Sheet } from "#src/ui/Sheet.tsx";
import { TimeField } from "#src/ui/TimeField.tsx";

import styles from "./TaskCard.module.scss";
import { TaskLog } from "./TaskLog.tsx";

const STATUSES: readonly { value: TaskStatus; label: string }[] = [
  { value: "backlog", label: "Бэклог" },
  { value: "doing", label: "В работе" },
  { value: "done", label: "Сделана" },
  { value: "killed", label: "Убита" },
];

// Карточка задачи целиком: название, поля, лог. Поля сохраняются по месту — кнопки
// «Сохранить» нет, потому что карточку открывают поправить одну строку, а не заполнить
// форму.
//
// Поля разложены сеткой, а не столбцом: в шторке высота дороже ширины, и десять строк
// подряд заставили бы скроллить там, где всё помещается в два ряда.
export function TaskCard({
  task,
  onClose,
}: {
  task: Task;
  onClose: () => void;
}): JSX.Element {
  const { projects, today, tomorrow } = useSnapshot();
  const { updateTask, deleteTask } = useStore();
  // Черновик живёт только пока название правят; вне правки показывается сама задача.
  // Иначе его пришлось бы синхронизировать со строкой списка, открытой под карточкой.
  const [draft, setDraft] = useState<string | null>(null);
  // Отмена держится флагом, а не состоянием: `blur` приходит сразу за Escape и без флага
  // сохранил бы то, от чего только что отказались.
  const cancelRef = useRef(false);

  const [pendingWeek, setPendingWeek] = useState<{ week: Day | null } | null>(
    null,
  );
  const [weekError, setWeekError] = useState<string | null>(null);
  const taskDay = task.plannedFor ?? task.eventOn;
  const taskWeek =
    taskDay === null ? (task.plannedWeek ?? null) : weekStart(taskDay);
  const project = projects.find((item) => item.id === task.projectId);

  function chooseWeek(day: Day | null): void {
    const week = day === null ? null : weekStart(day);
    setWeekError(null);
    if (week === taskWeek) {
      return;
    }
    if (taskDay !== null) {
      setPendingWeek({ week });
      return;
    }
    void updateTask(task.id, { plannedWeek: week });
  }

  function moveWithoutDay(): void {
    if (pendingWeek === null) {
      return;
    }
    void updateTask(task.id, {
      plannedWeek: pendingWeek.week,
      plannedFor: null,
      eventOn: null,
      eventTime: null,
    });
    setPendingWeek(null);
  }

  function moveToDay(day: Day | null): void {
    if (day === null || pendingWeek === null) {
      return;
    }
    if (weekStart(day) !== pendingWeek.week) {
      setWeekError("Выберите день новой недели.");
      return;
    }
    void updateTask(task.id, {
      plannedWeek: pendingWeek.week,
      plannedFor: task.plannedFor === null ? null : day,
      eventOn: task.eventOn === null ? null : day,
    });
    setPendingWeek(null);
  }

  function commitTitle(): void {
    const edited = draft;
    setDraft(null);
    if (cancelRef.current) {
      cancelRef.current = false;
      return;
    }
    if (edited === null) {
      return;
    }
    const next = edited.trim();
    // Пустое название задачу не описывает, а неизменившееся незачем везти на сервер.
    if (next.length === 0 || next === task.title) {
      return;
    }
    void updateTask(task.id, { title: next });
  }

  function onTitleKeys(e: KeyboardEvent<HTMLTextAreaElement>): void {
    // Название однострочное: перевод строки в нём не значит ничего, поэтому до поля не
    // доходит ни один из двух Enter'ов.
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.shiftKey) {
        e.currentTarget.blur();
      }
      return;
    }
    if (e.key === "Escape") {
      cancelRef.current = true;
      setDraft(null);
      e.currentTarget.blur();
    }
  }

  function plan(day: Day): void {
    // Повторный клик по выбранному дню снимает план: отдельная кнопка «убрать» здесь
    // была бы третьей в ряду из двух.
    void updateTask(task.id, {
      plannedFor: task.plannedFor === day ? null : day,
    });
  }

  function onDelete(): void {
    void deleteTask(task.id);
    onClose();
  }

  return (
    <Sheet
      foot={
        <Button variant="danger" onClick={onDelete}>
          Удалить задачу
        </Button>
      }
      head={
        <div className={styles.head}>
          <InlineText
            className={styles.title}
            label="Название задачи"
            maxLength={400}
            value={draft ?? task.title}
            onBlur={commitTitle}
            onChange={setDraft}
            onKeyDown={onTitleKeys}
          />
          <div className={styles.statuses}>
            {STATUSES.map((s) => (
              <button
                key={s.value}
                className={
                  s.value === task.status
                    ? `${styles.status} ${styles._on}`
                    : styles.status
                }
                type="button"
                onClick={() => {
                  void updateTask(task.id, { status: s.value });
                }}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      }
      onClose={onClose}
    >
      <div className={styles.fields}>
        <Field label="Проект">
          <div className={styles.withDot}>
            <ProjectDot id={task.projectId} muted={project?.system === true} />
            <select
              className={styles.select}
              value={task.projectId}
              onChange={(e) => {
                // Старая связь спринта принадлежит прежнему проекту; календарная неделя сохраняется.
                void updateTask(task.id, {
                  projectId: e.target.value,
                  sprintId: null,
                });
              }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </Field>

        <Field label="Неделя">
          <DateField
            placeholder="без недели"
            title="Неделя задачи"
            value={taskWeek}
            onChange={chooseWeek}
          />
          <span className={styles.note}>
            {taskWeek === null ? "Без срока" : weekLabel(taskWeek)}
          </span>
        </Field>

        {pendingWeek !== null && (
          <Field label="Перенос задачи" wide>
            <span className={styles.note}>
              {pendingWeek.week === null
                ? "Чтобы снять неделю, нужно также снять даты плана и события."
                : `Новая неделя: ${weekLabel(pendingWeek.week)}. Выберите день либо перенесите без дня.`}
            </span>
            {pendingWeek.week !== null && (
              <DateField
                placeholder="Выбрать день новой недели"
                title="День в новой неделе"
                value={pendingWeek.week}
                onChange={moveToDay}
              />
            )}
            {weekError !== null && <span role="alert">{weekError}</span>}
            <div className={styles.pair}>
              <Button onClick={moveWithoutDay}>
                {pendingWeek.week === null
                  ? "Снять неделю и даты"
                  : "Перенести без дня"}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setPendingWeek(null);
                }}
              >
                Отмена
              </Button>
            </div>
          </Field>
        )}

        <Field label="Напоминание" wide>
          <div className={styles.pair}>
            <div className={styles.grow}>
              <DateField
                placeholder="без напоминания"
                value={task.remindOn}
                onChange={(day) => {
                  void updateTask(task.id, { remindOn: day });
                }}
              />
            </div>
            <div className={styles.time}>
              <TimeField
                disabled={task.remindOn === null}
                value={task.remindTime}
                onChange={(time) => {
                  void updateTask(task.id, { remindTime: time });
                }}
              />
            </div>
          </div>
        </Field>

        <Field label="План" wide>
          <div className={styles.pair}>
            <button
              className={
                task.plannedFor === today
                  ? `${styles.day} ${styles._on}`
                  : styles.day
              }
              type="button"
              onClick={() => {
                plan(today);
              }}
            >
              Сегодня
            </button>
            <button
              className={
                task.plannedFor === tomorrow
                  ? `${styles.day} ${styles._on}`
                  : styles.day
              }
              type="button"
              onClick={() => {
                plan(tomorrow);
              }}
            >
              Завтра
            </button>
            <div className={styles.grow}>
              <DateField
                placeholder="другой день"
                value={task.plannedFor}
                onChange={(day) => {
                  void updateTask(task.id, { plannedFor: day });
                }}
              />
            </div>
          </div>
        </Field>

        <Field label="Событие" wide>
          <div className={styles.pair}>
            <div className={styles.grow}>
              <DateField
                placeholder="без события"
                value={task.eventOn}
                onChange={(day) => {
                  void updateTask(task.id, { eventOn: day });
                }}
              />
            </div>
            <div className={styles.time}>
              <TimeField
                disabled={task.eventOn === null}
                value={task.eventTime}
                onChange={(time) => {
                  void updateTask(task.id, { eventTime: time });
                }}
              />
            </div>
          </div>
          <span className={styles.note}>
            Событие попадает в день само — отмечать его не нужно.
          </span>
        </Field>
      </div>

      <TaskLog taskId={task.id} />
    </Sheet>
  );
}

function Field({
  label,
  wide = false,
  children,
}: {
  label: string;
  /** Поле на две колонки сетки: пара «дата + время» в одну не помещается. */
  wide?: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className={wide ? `${styles.field} ${styles._wide}` : styles.field}>
      <div className={styles.label}>{label}</div>
      {children}
    </div>
  );
}
