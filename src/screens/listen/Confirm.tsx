import { type JSX, useEffect } from "react";

import { Button } from "#src/ui/Button.tsx";

import styles from "./Confirm.module.scss";
import { useBackLayer } from "./layer.ts";

// Подтверждение необратимого: удаление выпуска и вывода, выход с неотправленным. Не
// `window.confirm` — системный диалог светлый, чужим шрифтом и на Android выглядит сбоем.
export function Confirm({
  title,
  text,
  confirmLabel,
  cancelLabel = "Отмена",
  danger = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  text?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): JSX.Element {
  const dismiss = useBackLayer(true, onCancel);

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

  return (
    <div className={styles.root}>
      <div className={styles.backdrop} onClick={dismiss} />
      <section className={styles.dialog} aria-modal role="alertdialog">
        <h2 className={styles.title}>{title}</h2>
        {text !== undefined && <p className={styles.text}>{text}</p>}
        <div className={styles.actions}>
          <Button variant="ghost" onClick={dismiss}>
            {cancelLabel}
          </Button>
          <Button
            autoFocus
            variant={danger ? "danger" : "primary"}
            onClick={() => {
              onConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </section>
    </div>
  );
}
