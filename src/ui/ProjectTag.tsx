import type { JSX } from "react";

import styles from "./ProjectTag.module.scss";
import { projectColor, withAlpha } from "./project-color.ts";

// Метка проекта: цвет берётся из хеша идентификатора, поэтому одинаков во всех списках.
// Цвета инлайновые — их набор известен только во время выполнения, в SCSS его не выразить.
export function ProjectTag({
  id,
  name,
  muted = false,
  system = false,
}: {
  id: string;
  name: string;
  muted?: boolean;
  system?: boolean;
}): JSX.Element {
  const color = projectColor(id, system);
  const paint = {
    background: withAlpha(color, muted ? "1a" : "33"),
    boxShadow: `inset 0 0 0 1px ${withAlpha(color, "4d")}`,
    // Цвет проекта остаётся в подложке и рамке, а светлый текст не теряет контраст на
    // фиолетовых и синих оттенках палитры.
    ...(muted ? {} : { color: "#eef9ff" }),
  };
  return (
    <span className={styles.root} style={paint}>
      {name}
    </span>
  );
}

/** Точка того же цвета — когда имя проекта уже видно рядом и повторять его незачем. */
export function ProjectDot({
  id,
  muted = false,
}: {
  id: string;
  /** Служебный проект: метка серая, чтобы он не читался как обычный. */
  muted?: boolean;
}): JSX.Element {
  if (muted) {
    return <span className={`${styles.dot} ${styles._muted}`} />;
  }
  return (
    <span className={styles.dot} style={{ background: projectColor(id) }} />
  );
}
