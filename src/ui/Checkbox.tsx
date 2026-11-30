import type { JSX } from "react";

import styles from "./Checkbox.module.scss";
import { IconCheck } from "./icon.tsx";

// Квадратный чекбокс со скруглением 6px — круг в этом языке означает аватар или метку.
// Нативный `input` спрятан, но остаётся носителем состояния и фокуса: клавиатура и
// программы чтения с экрана работают без дополнительной разметки.
export function Checkbox({
  checked,
  onToggle,
  title,
  disabled = false,
}: {
  checked: boolean;
  onToggle: () => void;
  title?: string;
  disabled?: boolean;
}): JSX.Element {
  return (
    <label className={styles.root} title={title}>
      <input
        className={styles.input}
        checked={checked}
        disabled={disabled}
        type="checkbox"
        onChange={onToggle}
      />
      <span className={styles.box}>
        <span className={styles.mark}>
          <IconCheck />
        </span>
      </span>
    </label>
  );
}
