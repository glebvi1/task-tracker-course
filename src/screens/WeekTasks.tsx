import { type JSX, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import type { Day, Project, Task } from "#src/domain/model.ts";
import { useSnapshot } from "#src/store/store.tsx";
import { Progress } from "#src/ui/Progress.tsx";
import { ProjectDot } from "#src/ui/ProjectTag.tsx";
import { Section } from "#src/ui/Section.tsx";
import { Empty } from "#src/ui/State.tsx";

import { TaskCard } from "./TaskCard.tsx";
import { TaskRow } from "./TaskRow.tsx";
import styles from "./WeekTasks.module.scss";

export function WeekTasks({
  from,
  to,
  exclude,
  projectId,
}: {
  from: Day;
  to: Day;
  exclude: ReadonlySet<string>;
  projectId: string | null;
}): JSX.Element {
  const { tasks, projects } = useSnapshot();
  const [openId, setOpenId] = useState<string | null>(null);

  const groups = useMemo(() => {
    const remaining = tasks.filter(
      (task) =>
        !exclude.has(task.id) &&
        task.plannedFor === null &&
        task.eventOn === null &&
        (projectId === null || task.projectId === projectId),
    );
    return weekGroups(remaining, projects, from, to);
  }, [tasks, projects, from, to, exclude, projectId]);
  const total = groups.reduce((sum, g) => sum + g.tasks.length, 0);
  const done = groups.reduce((sum, g) => sum + g.done, 0);
  const open = tasks.find((t) => t.id === openId);

  return (
    <>
      <Section
        note={total === 0 ? undefined : <Progress done={done} total={total} />}
        title="Без дня"
      >
        {groups.length === 0 ? (
          <Empty
            hint="Назначенные на день задачи показаны на доске выше."
            title="На эту неделю нет задач без дня"
          />
        ) : (
          <div className={styles.groups}>
            {groups.map((group) => (
              <section key={group.project.id} className={styles.group}>
                <GroupHead group={group} />
                <div className={styles.groupRows}>
                  {group.tasks.map((task) => (
                    <TaskRow
                      key={task.id}
                      pickable={false}
                      project={undefined}
                      task={task}
                      onOpen={() => {
                        setOpenId(task.id);
                      }}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </Section>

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

/** Задачи недели, разложенные по проектам: метка проекта в строке заменяется заголовком группы. */
export interface WeekGroup {
  readonly project: Project;
  readonly tasks: readonly Task[];
  readonly done: number;
}

function GroupHead({ group }: { group: WeekGroup }): JSX.Element {
  return (
    <div className={styles.groupHead}>
      <ProjectDot id={group.project.id} muted={group.project.system} />
      <Link className={styles.groupName} to={`/projects/${group.project.id}`}>
        {group.project.name}
      </Link>
      <Progress done={group.done} total={group.tasks.length} />
    </div>
  );
}

/** Каждая задача относится только к одной календарной неделе. */
export function weekGroups(
  tasks: readonly Task[],
  projects: readonly Project[],
  from: Day,
  to: Day,
): WeekGroup[] {
  const known = new Map(projects.map((p) => [p.id, p] as const));

  const byProject = new Map<string, Task[]>();
  for (const task of tasks) {
    if (!inCalendarWeek(task, from, to)) {
      continue;
    }
    const kept = byProject.get(task.projectId);
    if (kept === undefined) {
      byProject.set(task.projectId, [task]);
      continue;
    }
    kept.push(task);
  }

  const groups: WeekGroup[] = [];
  for (const [projectId, own] of byProject) {
    const project = known.get(projectId);
    // Проект мог исчезнуть из снапшота между запросами — группа без имени бесполезна.
    if (project === undefined) {
      continue;
    }
    groups.push({
      done: own.filter((t) => t.status === "done").length,
      project,
      tasks: own.slice().sort(byOrder),
    });
  }
  return groups.sort(byWeight);
}

function inCalendarWeek(task: Task, from: Day, to: Day): boolean {
  const day = task.plannedFor ?? task.eventOn ?? task.plannedWeek ?? null;
  return day !== null && day >= from && day <= to;
}

const RANK: Record<Task["status"], number> = {
  backlog: 1,
  doing: 0,
  done: 2,
  killed: 3,
};

// Живое сверху, закрытое ниже — тот же порядок, что в ленте дня. Своя копия, а не общий
// модуль: четыре строки сравнения дешевле в сопровождении, чем предок на два экрана.
function byOrder(a: Task, b: Task): number {
  const rank = RANK[a.status] - RANK[b.status];
  return rank === 0 ? a.title.localeCompare(b.title) : rank;
}

// Служебный проект — приёмник напоминаний и разного, смотреть на него каждую неделю незачем;
// он уходит вниз, как и в списке проектов. Остальные — по объёму взятого.
function byWeight(a: WeekGroup, b: WeekGroup): number {
  if (a.project.system !== b.project.system) {
    return a.project.system ? 1 : -1;
  }
  const size = b.tasks.length - a.tasks.length;
  return size === 0 ? a.project.name.localeCompare(b.project.name) : size;
}

export const onlyForTesting = { GroupHead };
