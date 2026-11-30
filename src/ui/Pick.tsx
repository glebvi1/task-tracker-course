import { type JSX, useEffect, useRef } from "react";

import styles from "./Pick.module.scss";
import { IconCheck } from "./icon.tsx";

// Маркер выбора в режиме планирования. Намеренно круглый: квадратная галочка в этой системе
// означает ровно одно — «задача сделана», и спутать «выбрал на неделю» с «закрыл» нельзя.
// Форма, цвет и место в строке у них разные, а не только состояние.
export function Pick({
  checked,
  mixed = false,
  onToggle,
  title,
}: {
  checked: boolean;
  /** Выбрана часть вложенного (задачи спринта) — промежуточное состояние. */
  mixed?: boolean;
  onToggle: () => void;
  title?: string;
}): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);

  // `indeterminate` не выражается атрибутом — только свойством узла, поэтому его
  // приходится проставлять после рендера.
  useEffect(() => {
    const node = inputRef.current;
    if (node !== null) {
      node.indeterminate = mixed;
    }
  }, [mixed]);

  const cls = [
    styles.mark,
    checked ? styles._on : "",
    mixed ? styles._mixed : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <label className={styles.root} title={title}>
      <input
        ref={inputRef}
        className={styles.input}
        checked={checked}
        type="checkbox"
        onChange={onToggle}
      />
      <span className={cls}>{checked && !mixed && <IconCheck />}</span>
    </label>
  );
}
