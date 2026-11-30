import { type JSX, type SyntheticEvent, useEffect, useState } from "react";

import { Button } from "#src/ui/Button.tsx";

import styles from "./Confirm.module.scss";
import own from "./Rename.module.scss";
import { useBackLayer } from "./layer.ts";

// Переименование выпуска — отдельный маленький диалог: название в строке библиотеки обрезано
// двумя строками и правке по месту не подходит.
export function Rename({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (title: string) => void;
  onCancel: () => void;
}): JSX.Element {
  const [title, setTitle] = useState(initial);
  const dismiss = useBackLayer(true, onCancel);
  const trimmed = title.trim();

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") {
        e.stopPropagation();
        dismiss();
      }
    }
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
    };
  }, [dismiss]);

  function onSubmit(e: SyntheticEvent): void {
    e.preventDefault();
    if (trimmed === "" || trimmed === initial) {
      dismiss();
      return;
    }
    onSave(trimmed.slice(0, 400));
  }

  return (
    <div className={styles.root}>
      <div className={styles.backdrop} onClick={dismiss} />
      <form
        className={styles.dialog}
        aria-modal
        role="dialog"
        onSubmit={onSubmit}
      >
        <h2 className={styles.title}>Переименовать</h2>
        <input
          className={own.field}
          aria-label="Название выпуска"
          autoFocus
          enterKeyHint="done"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
          }}
        />
        <div className={styles.actions}>
          <Button variant="ghost" onClick={dismiss}>
            Отмена
          </Button>
          <Button disabled={trimmed === ""} type="submit" variant="primary">
            Сохранить
          </Button>
        </div>
      </form>
    </div>
  );
}
