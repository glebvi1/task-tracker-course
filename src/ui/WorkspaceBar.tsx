import {
  type JSX,
  type SyntheticEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";

import { useSnapshot, useStore } from "#src/store/store.tsx";

import { Button } from "./Button.tsx";
import { Sheet } from "./Sheet.tsx";
import styles from "./WorkspaceBar.module.scss";
import { IconPlus, IconSearch } from "./icon.tsx";

export function WorkspaceBar(): JSX.Element {
  const { projects, tasks, today } = useSnapshot();
  const { createTask } = useStore();
  const navigate = useNavigate();
  const searchRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [chosen, setChosen] = useState("");
  const [saving, setSaving] = useState(false);
  const live = projects.filter((p) => !p.archived);
  const projectId = chosen || live[0]?.id || "";
  const needle = query.trim().toLocaleLowerCase("ru");
  const matches =
    needle === ""
      ? []
      : tasks
          .filter((t) => t.title.toLocaleLowerCase("ru").includes(needle))
          .slice(0, 6);
  const foundProjects =
    needle === ""
      ? []
      : projects
          .filter((p) => p.name.toLocaleLowerCase("ru").includes(needle))
          .slice(0, 4);

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === "Escape") {
        setQuery("");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  async function submit(event: SyntheticEvent): Promise<void> {
    event.preventDefault();
    if (savingRef.current || title.trim() === "" || projectId === "") {
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const task = await createTask({ title: title.trim(), projectId });
    savingRef.current = false;
    setSaving(false);
    if (task !== null) {
      setAdding(false);
      setTitle("");
      void navigate(`/tasks/${task.id}`);
    }
  }

  function open(path: string): void {
    setQuery("");
    void navigate(path);
  }

  return (
    <>
      <div className={styles.root}>
        <div
          className={styles.search}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setQuery("");
            }
          }}
        >
          <IconSearch />
          <input
            ref={searchRef}
            aria-label="Поиск задач и проектов"
            placeholder="Поиск задач и проектов"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
          />
          <kbd>Ctrl K</kbd>
          {needle !== "" && (
            <div className={styles.results}>
              {foundProjects.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    open(`/projects/${p.id}`);
                  }}
                >
                  <span>{p.name}</span>
                  <small>Проект</small>
                </button>
              ))}
              {matches.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    open(`/tasks/${t.id}`);
                  }}
                >
                  <span>{t.title}</span>
                  <small>Задача</small>
                </button>
              ))}
              {matches.length + foundProjects.length === 0 && (
                <p>Ничего не найдено</p>
              )}
            </div>
          )}
        </div>
        <time className={styles.today} dateTime={today}>
          {new Intl.DateTimeFormat("ru", {
            weekday: "short",
            day: "numeric",
            month: "long",
            timeZone: "Europe/Moscow",
          }).format(new Date(`${today}T12:00:00+03:00`))}
        </time>
        <Button
          disabled={live.length === 0}
          variant="primary"
          onClick={() => {
            setAdding(true);
          }}
        >
          <IconPlus /> Новая задача
        </Button>
      </div>
      {adding && (
        <Sheet
          head={<h2 className={styles.title}>Новая задача</h2>}
          onClose={() => {
            setAdding(false);
          }}
        >
          <form
            className={styles.form}
            onSubmit={(e) => {
              void submit(e);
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
                onChange={(e) => {
                  setTitle(e.target.value);
                }}
              />
            </label>
            <label>
              Проект
              <select
                aria-label="Проект"
                disabled={saving}
                value={projectId}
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
            </label>
            <Button
              disabled={saving || title.trim() === ""}
              type="submit"
              variant="primary"
            >
              {saving ? "Сохранение" : "Добавить задачу"}
            </Button>
          </form>
        </Sheet>
      )}
    </>
  );
}
