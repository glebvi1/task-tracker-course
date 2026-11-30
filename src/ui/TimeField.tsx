import { type JSX, useCallback, useRef, useState } from "react";
import * as v from "valibot";

import { TimeSchema } from "#src/domain/model.ts";

import styles from "./TimeField.module.scss";
import { useDismiss } from "./dismiss.ts";
import { IconClock } from "./icon.tsx";

// Поле времени — пара к `DateField` и устроено так же: свой поповер вместо нативного
// `input[type=time]`, который браузер рисует по-своему и в тёмной теме выбивается.
// Внутри — готовые получасовые слоты (ими закрывается почти всё) и строка для точного
// времени: встреча в 14:20 не должна упираться в шаг списка.
export function TimeField({
  value,
  onChange,
  disabled = false,
  placeholder = "время",
}: {
  value: string | null;
  onChange: (time: string | null) => void;
  disabled?: boolean;
  placeholder?: string;
}): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(value ?? "");

  const close = useCallback(() => {
    setOpen(false);
  }, []);
  useDismiss(layerRef, open, close);

  function onTrigger(): void {
    setTyped(value ?? "");
    setOpen(!open);
  }

  function pick(time: string): void {
    onChange(time);
    setOpen(false);
  }

  function onTypedCommit(): void {
    const parsed = v.safeParse(TimeSchema, typed.trim());
    if (parsed.success) {
      pick(parsed.output);
    } else {
      setTyped(value ?? "");
    }
  }

  return (
    <div ref={layerRef} className={styles.root}>
      <button
        className={styles.trigger}
        disabled={disabled}
        type="button"
        onClick={onTrigger}
      >
        <span className={styles.icon}>
          <IconClock />
        </span>
        <span className={value === null ? styles.blank : styles.value}>
          {value ?? placeholder}
        </span>
      </button>

      {open && (
        <div className={styles.sheet}>
          <input
            className={styles.input}
            placeholder="чч:мм"
            value={typed}
            onBlur={onTypedCommit}
            onChange={(e) => {
              setTyped(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                onTypedCommit();
              }
            }}
          />
          <div className={styles.slots}>
            {SLOTS.map((slot) => (
              <button
                key={slot}
                className={
                  slot === value ? `${styles.slot} ${styles._on}` : styles.slot
                }
                type="button"
                onClick={() => {
                  pick(slot);
                }}
              >
                {slot}
              </button>
            ))}
          </div>
          <div className={styles.foot}>
            <button
              className={styles.action}
              disabled={value === null}
              type="button"
              onClick={() => {
                onChange(null);
                setOpen(false);
              }}
            >
              Очистить
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Получасовая сетка суток: 48 строк, короче — начинает не хватать, длиннее — не пролистать. */
const SLOTS: readonly string[] = Array.from({ length: 48 }, (_, i) => {
  const hour = Math.floor(i / 2);
  const minute = i % 2 === 0 ? "00" : "30";
  return `${String(hour).padStart(2, "0")}:${minute}`;
});
