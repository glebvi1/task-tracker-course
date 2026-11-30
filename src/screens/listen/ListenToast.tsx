import type { JSX } from "react";

import { useHub } from "#src/listen/hub.ts";
import { toasts } from "#src/listen/sync.ts";

import styles from "./ListenToast.module.scss";

// Короткое сообщение раздела с действием: «Отмечено прослушанным · Отменить», «Уже в
// библиотеке». Живёт в каркасе, а не в экране: отменить отметку можно и уйдя со строки.
export function ListenToast(): JSX.Element | null {
  const toast = useHub(toasts, (t) => t);
  if (toast === null) {
    return null;
  }
  return (
    <div key={toast.id} className={styles.root} role="status">
      <span className={styles.text}>{toast.text}</span>
      {toast.action !== null && (
        <button
          className={styles.action}
          type="button"
          onClick={() => {
            toast.action?.run();
            toasts.set(null);
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
}
