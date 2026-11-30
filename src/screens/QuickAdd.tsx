import { type SyntheticEvent, type JSX, useState } from "react";

import type { TaskInput } from "#src/api/client.ts";
import type { Day } from "#src/domain/model.ts";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { VoiceInput } from "#src/ui/VoiceInput.tsx";
import { IconPlus } from "#src/ui/icon.tsx";

import styles from "./QuickAdd.module.scss";

// Быстрый ввод одной строкой. Проект обязателен по домену, поэтому когда он не задан
// контекстом экрана — рядом стоит компактный выбор, а не отдельный шаг формы.
export function QuickAdd({
  fixedProjectId,
  sprintId = null,
  plannedWeek = null,
  plannedFor,
  placeholder,
}: {
  fixedProjectId: string | null;
  sprintId?: string | null;
  plannedWeek?: Day | null;
  plannedFor: Day | null;
  placeholder: string;
}): JSX.Element {
  const { projects } = useSnapshot();
  const { createTask } = useStore();
  const live = projects.filter((p) => !p.archived);
  const [title, setTitle] = useState("");
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [chosen, setChosen] = useState(live[0]?.id ?? "");

  const projectId = fixedProjectId ?? chosen;
  const ready = title.trim().length > 0 && projectId !== "" && !voiceBusy;

  function onSubmit(e: SyntheticEvent): void {
    e.preventDefault();
    if (!ready) {
      return;
    }
    const input: TaskInput = {
      projectId,
      title: title.trim(),
      ...(sprintId === null ? {} : { sprintId }),
      ...(plannedFor === null ? {} : { plannedFor }),
      ...(plannedWeek === null ? {} : { plannedWeek }),
      ...(plannedWeek === null ? {} : { plannedWeek }),
    };
    void createTask(input);
    setTitle("");
  }

  if (live.length === 0) {
    return (
      <div className={styles.blocked}>
        Сначала заведите проект — задача без проекта не живёт.
      </div>
    );
  }

  return (
    <form className={styles.root} onSubmit={onSubmit}>
      <span className={styles.mark}>
        <IconPlus />
      </span>
      <input
        className={styles.input}
        placeholder={placeholder}
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
        }}
      />
      <VoiceInput
        onBusyChange={setVoiceBusy}
        onText={(text) => {
          setTitle((current) => (current ? `${current} ${text}` : text));
        }}
      />
      {fixedProjectId === null && (
        <select
          className={styles.project}
          value={chosen}
          onChange={(e) => {
            setChosen(e.target.value);
          }}
        >
          {live.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
      <button className={styles.submit} disabled={!ready} type="submit">
        Добавить
      </button>
    </form>
  );
}
