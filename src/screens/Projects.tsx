import { type SyntheticEvent, type JSX, useState } from "react";
import { Link } from "react-router-dom";

import type { Project } from "#src/domain/model.ts";
import { dayLabel, weekEnd, weekStart } from "#src/domain/time.ts";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { PageHead } from "#src/ui/PageHead.tsx";
import { Section } from "#src/ui/Section.tsx";
import { Empty } from "#src/ui/State.tsx";
import { IconPlus, IconProjects, IconTrash } from "#src/ui/icon.tsx";
import { projectColor } from "#src/ui/project-color.ts";

import styles from "./Projects.module.scss";
import { weekGroups } from "./WeekTasks.tsx";

// Список проектов. Архив держим отдельной группой внизу, а не прячем совсем: проект
// уходит в архив, когда закончился, но его задачи и логи остаются частью истории.
// Служебные проекты («Разное», «Календарь») — тоже отдельная группа внизу: заводил их не
// человек, и в общем ряду они каждый день оттягивали бы на себя внимание.
export function Projects(): JSX.Element {
  const { projects, tasks, today } = useSnapshot();
  const { createProject } = useStore();
  const [name, setName] = useState("");

  const live = projects.filter((p) => !p.archived && !p.system);
  const system = projects.filter((p) => !p.archived && p.system);
  const archived = projects.filter((p) => p.archived);
  const weekly = weekGroups(tasks, projects, weekStart(today), weekEnd(today));
  const total = weekly.reduce((sum, group) => sum + group.tasks.length, 0);
  const done = weekly.reduce((sum, group) => sum + group.done, 0);
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);

  function onSubmit(e: SyntheticEvent): void {
    e.preventDefault();
    const next = name.trim();
    if (next.length === 0) {
      return;
    }
    void createProject({ name: next });
    setName("");
  }

  return (
    <>
      <span className={styles.eyebrow}>Моё пространство</span>
      <PageHead hint={`Активных: ${String(live.length)}`} title="Проекты" />

      <section className={styles.hero} aria-label="Прогресс недели">
        <div className={styles.heroCopy}>
          <span className={styles.heroLabel}>Эта неделя</span>
          <h2>
            {dayLabel(weekStart(today))} — {dayLabel(weekEnd(today))}
          </h2>
          <Link to="/calendar">Открыть календарь →</Link>
        </div>
        <div className={styles.heroProgress}>
          <svg className={styles.ring} aria-hidden viewBox="0 0 120 120">
            <circle className={styles.ringTrack} cx="60" cy="60" r="52" />
            <circle
              className={styles.ringFill}
              cx="60"
              cy="60"
              pathLength="100"
              r="52"
              strokeDasharray={`${String(percent)} 100`}
            />
          </svg>
          <strong>{percent}%</strong>
          <span>выполнено</span>
        </div>
        <div className={styles.heroFoot}>
          {done} из {total} задач недели завершено · В работе:{" "}
          {tasks.filter((task) => task.status === "doing").length}
        </div>
      </section>

      <form className={styles.add} onSubmit={onSubmit}>
        <span className={styles.addMark}>
          <IconPlus />
        </span>
        <input
          className={styles.addInput}
          placeholder="Название нового проекта"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        <button
          className={styles.addSubmit}
          disabled={name.trim().length === 0}
          type="submit"
        >
          Завести
        </button>
      </form>

      {projects.length === 0 ? (
        <div className={styles.blank}>
          <Empty
            hint="Проект — главная сущность: задача без проекта не живёт."
            title="Проектов пока нет"
          />
        </div>
      ) : (
        <>
          {live.length > 0 && (
            <Section title="Активные">
              <div className={styles.grid}>
                {live.map((p) => (
                  <Row key={p.id} project={p} />
                ))}
              </div>
            </Section>
          )}
          {system.length > 0 && (
            <Section note="заводятся сами" title="Служебные">
              {system.map((p) => (
                <Row key={p.id} project={p} />
              ))}
            </Section>
          )}
          {archived.length > 0 && (
            <Section title="Архив">
              {archived.map((p) => (
                <Row key={p.id} project={p} />
              ))}
            </Section>
          )}
        </>
      )}
    </>
  );
}

function Row({ project }: { project: Project }): JSX.Element {
  const { updateProject, deleteProject } = useStore();
  const { tasks } = useSnapshot();
  const own = tasks.filter((task) => task.projectId === project.id);
  const done = own.filter((task) => task.status === "done").length;
  const progress = own.length === 0 ? 0 : Math.round((done / own.length) * 100);
  const next =
    own.find((task) => task.status === "doing") ??
    own.find((task) => task.status === "backlog");

  function onDelete(): void {
    const sure = window.confirm(
      `Удалить проект «${project.name}» со всеми задачами и логами?`,
    );
    if (sure) {
      void deleteProject(project.id);
    }
  }

  const cls = [
    styles.row,
    project.archived ? styles._archived : "",
    project.system ? styles._system : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls}>
      <Link className={styles.name} to={`/projects/${project.id}`}>
        <span className={styles.cardTop}>
          <span
            className={styles.projectMark}
            style={{ color: projectColor(project.id, project.system) }}
          >
            <IconProjects />
          </span>
          <span className={styles.open} aria-hidden>
            ↗
          </span>
        </span>
        <h3>{project.name}</h3>
        <p className={styles.note}>{project.note || "Описание не добавлено"}</p>
        <span className={styles.progressLine}>
          <span className={styles.track}>
            <span
              style={{
                width: `${String(progress)}%`,
                background: projectColor(project.id, project.system),
              }}
            />
          </span>
          <span>{progress}%</span>
        </span>
        <span className={styles.cardBottom}>
          <span className={styles.nextLabel}>Следующий шаг</span>
          <strong>
            {next?.title ??
              (own.length === 0
                ? "Добавьте первую задачу"
                : "Все задачи завершены")}
          </strong>
          <span className={styles.stats}>
            {done} из {own.length} задач завершено
          </span>
        </span>
      </Link>
      {/* Служебный проект удалить и убрать в архив нельзя — иначе разбору речи и
          календарю некуда складывать. Кнопок для него просто нет. */}
      {!project.system && (
        <div className={styles.actions}>
          <button
            className={styles.action}
            type="button"
            onClick={() => {
              void updateProject(project.id, { archived: !project.archived });
            }}
          >
            {project.archived ? "Вернуть" : "В архив"}
          </button>
          <button
            className={styles.drop}
            aria-label="Удалить проект"
            type="button"
            onClick={onDelete}
          >
            <IconTrash />
          </button>
        </div>
      )}
    </div>
  );
}
