import { type JSX, useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";

import { ApiError, journalEntry } from "#src/api/client.ts";
import type { JournalEntry } from "#src/domain/model.ts";
import { dayLabel, moscowTime } from "#src/domain/time.ts";
import { useSnapshot } from "#src/store/store.tsx";
import { Empty, Failure, Loading } from "#src/ui/State.tsx";

import styles from "./RecordLink.module.scss";
import { TaskCard } from "./TaskCard.tsx";

export function TaskLink(): JSX.Element {
  const { id } = useParams();
  const { tasks, projects } = useSnapshot();
  const navigate = useNavigate();
  const task = tasks.find((item) => item.id === id);

  if (task === undefined) {
    return <MissingRecord title="Задача не найдена" />;
  }
  const project = projects.find((item) => item.id === task.projectId);
  return (
    <section className={styles.root}>
      <h1>{task.title}</h1>
      <Link to={`/projects/${encodeURIComponent(task.projectId)}`}>
        {project?.name ?? "Открыть проект"}
      </Link>
      <TaskCard
        task={task}
        onClose={() => {
          void navigate(`/projects/${encodeURIComponent(task.projectId)}`, {
            replace: true,
          });
        }}
      />
    </section>
  );
}

export function LogLink(): JSX.Element {
  const { id } = useParams();
  const { logs } = useSnapshot();
  const log = logs.find((item) => item.id === id);
  if (log === undefined) {
    return <MissingRecord title="Комментарий не найден" />;
  }
  return (
    <Navigate
      replace
      to={`/tasks/${encodeURIComponent(log.taskId)}#log-${encodeURIComponent(log.id)}`}
    />
  );
}

export function JournalLink(): JSX.Element {
  const { id } = useParams();
  const [entry, setEntry] = useState<JournalEntry | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (id === undefined) {
      return;
    }
    let active = true;
    void journalEntry(id).then(
      (loaded) => {
        if (active) {
          setEntry(loaded);
          setFailure(null);
        }
      },
      (error: unknown) => {
        if (active) {
          setFailure(
            error instanceof ApiError
              ? error.message
              : "Не удалось загрузить запись дневника",
          );
        }
      },
    );
    return () => {
      active = false;
    };
  }, [id]);

  if (failure !== null) {
    return <Failure text={failure} />;
  }
  if (entry === null || entry.id !== id) {
    return <Loading />;
  }
  return <JournalContent entry={entry} />;
}

function JournalContent({ entry }: { entry: JournalEntry }): JSX.Element {
  return (
    <article className={styles.root}>
      <h1>Дневник · {dayLabel(entry.day)}</h1>
      <p>
        Записано:{" "}
        {new Date(entry.at).toLocaleDateString("ru-RU", {
          timeZone: "Europe/Moscow",
        })}
        , {moscowTime(new Date(entry.at))}
      </p>
      <div className={styles.text}>{entry.text}</div>
      <Link to={`/journal?date=${entry.day}&view=day`}>
        Открыть день в дневнике
      </Link>
    </article>
  );
}

function MissingRecord({ title }: { title: string }): JSX.Element {
  return (
    <Empty
      action={<Link to="/projects">К проектам</Link>}
      hint="Возможно, запись удалена."
      title={title}
    />
  );
}

export const onlyForTesting = { JournalContent };
