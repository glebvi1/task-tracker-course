import { type JSX, useState } from "react";

import type { Day, Project, Task, TaskLog } from "#src/domain/model.ts";
import { moscowDay, moscowTime } from "#src/domain/time.ts";
import { useSnapshot } from "#src/store/store.tsx";
import { Section } from "#src/ui/Section.tsx";
import { Empty } from "#src/ui/State.tsx";

import styles from "./CalendarDay.module.scss";
import { JournalFeed } from "./Journal.tsx";
import { RoutineDay } from "./RoutineDay.tsx";
import { TaskCard } from "./TaskCard.tsx";
import { TaskRow } from "./TaskRow.tsx";

// День календаря — это не расписание по часам: время в системе есть только у события и
// напоминания, а работа временем не размечается. Поэтому день собран из трёх лент: дела,
// отчёты и лог — ровно то, что за день накопилось.
//
// Напоминания лежат в общей ленте дел, а не в своей: напоминание — это дело, которое надо
// сделать, и отдельной лентой внизу оно читалось как справка, мимо которой можно пройти.
export function CalendarDay({ day }: { day: Day }): JSX.Element {
  const { tasks, projects, logs } = useSnapshot();
  const [openId, setOpenId] = useState<string | null>(null);

  const deeds = dayTasks(tasks, day).filter((task) => !task.routineId);
  const entries = dayLogs(logs, day);
  const open = tasks.find((t) => t.id === openId);

  // Метка проекта здесь нужна всегда: календарь смотрят поверх всех проектов сразу, и
  // без неё строка «созвон» не говорит ничего.
  function projectOf(task: Task): Project | undefined {
    return projects.find((p) => p.id === task.projectId);
  }

  return (
    <>
      <Section note={String(deeds.length)} title="Дела дня">
        {deeds.length === 0 ? (
          <Empty
            hint="Ни выбранных задач, ни напоминаний, ни событий."
            title="В этот день ничего не отмечено"
          />
        ) : (
          deeds.map((task) => (
            <TaskRow
              key={task.id}
              project={projectOf(task)}
              task={task}
              onOpen={() => {
                setOpenId(task.id);
              }}
            />
          ))
        )}
      </Section>

      <Section title="Рутины дня">
        <RoutineDay day={day} />
      </Section>

      <Section title="Дневник">
        <JournalFeed key={day} day={day} />
      </Section>

      {entries.length > 0 && (
        <Section note={String(entries.length)} title="Лог дня">
          <div className={styles.log}>
            {entries.map((entry) => (
              <div key={entry.id} className={styles.entry}>
                <span className={styles.at}>
                  {moscowTime(new Date(entry.at))}
                </span>
                <span className={styles.body}>
                  <span className={styles.what}>{titleOf(tasks, entry)}</span>
                  <span className={styles.text}>{entry.text}</span>
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}

      {open !== undefined && (
        <TaskCard
          key={open.id}
          task={open}
          onClose={() => {
            setOpenId(null);
          }}
        />
      )}
    </>
  );
}

/** Фактическое завершение хранится в истории и не определяет место задачи в плане. */
export function dayTasks(tasks: readonly Task[], day: Day): Task[] {
  const kept = tasks.filter(
    (t) =>
      (t.plannedFor ??
        t.eventOn ??
        (t.plannedWeek == null ? t.remindOn : null)) === day,
  );
  return kept.sort((a, b) => byOrder(a, b, day));
}

const RANK: Record<Task["status"], number> = {
  doing: 0,
  backlog: 1,
  done: 2,
  killed: 3,
};

// Живое сверху, закрытое ниже: в прошлом дне важнее итог, а в сегодняшнем — то, что ещё
// можно сделать. Один порядок обслуживает оба случая.
function byOrder(a: Task, b: Task, day: Day): number {
  const rank = RANK[a.status] - RANK[b.status];
  if (rank !== 0) {
    return rank;
  }
  // Напоминание — дело с назначенным днём, его не переносят на завтра одним движением мыши.
  // Поэтому среди живых оно идёт впереди выбранного руками.
  const bell = Number(b.remindOn === day) - Number(a.remindOn === day);
  return bell === 0 ? a.title.localeCompare(b.title) : bell;
}

function dayLogs(logs: readonly TaskLog[], day: Day): TaskLog[] {
  return logs
    .filter((l) => moscowDay(new Date(l.at)) === day)
    .slice()
    .sort((a, b) => a.at.localeCompare(b.at));
}

function titleOf(tasks: readonly Task[], entry: TaskLog): string {
  return tasks.find((t) => t.id === entry.taskId)?.title ?? "задача удалена";
}
