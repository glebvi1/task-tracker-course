import { type JSX, type ReactNode, useEffect, useRef } from "react";

import { IconMore } from "#src/ui/icon.tsx";

import styles from "./Menu.module.scss";
import { useBackLayer } from "./layer.ts";

// Меню «⋯». Открытое меню — слой истории: «назад» закрывает его, а не уводит с экрана. Меню
// не выходит за край окна: у нижней строки списка оно раскрывается вверх.

export interface MenuItem {
  key: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Подпись справа у недоступного пункта, например «нужна сеть». */
  hint?: string;
}

export function Menu({
  items,
  label = "Меню",
  open,
  onOpenChange,
  className,
}: {
  items: readonly MenuItem[];
  label?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  className?: string;
}): JSX.Element {
  const rootRef = useRef<HTMLSpanElement>(null);
  const dismiss = useBackLayer(open, () => {
    onOpenChange(false);
  });

  // У нижней строки списка меню раскрывается вверх. Направление ставится атрибутом прямо при
  // монтировании списка: отдельное состояние перерисовывало бы меню вторым проходом.
  function place(list: HTMLDivElement | null): void {
    const root = rootRef.current;
    if (list === null || root === null) {
      return;
    }
    const rect = root.getBoundingClientRect();
    const height = list.offsetHeight;
    list.dataset.up = String(
      rect.bottom + height + 12 > visibleBottom() && rect.top > height,
    );
  }

  useEffect(() => {
    if (!open) {
      return;
    }
    function onPointer(e: PointerEvent): void {
      if (
        e.target instanceof Node &&
        rootRef.current?.contains(e.target) !== true
      ) {
        dismiss();
      }
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") {
        e.stopPropagation();
        dismiss();
      }
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, dismiss]);

  return (
    <span
      ref={rootRef}
      className={
        className === undefined ? styles.root : `${styles.root} ${className}`
      }
    >
      <button
        className={open ? `${styles.trigger} ${styles._open}` : styles.trigger}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={label}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          if (open) {
            dismiss();
          } else {
            onOpenChange(true);
          }
        }}
      >
        <IconMore />
      </button>
      {open && (
        <div
          ref={place}
          className={styles.list}
          role="menu"
          onClick={(e) => {
            e.stopPropagation();
          }}
        >
          {items.map((item) => (
            <button
              key={item.key}
              className={
                item.danger === true
                  ? `${styles.item} ${styles._danger}`
                  : styles.item
              }
              disabled={item.disabled}
              role="menuitem"
              type="button"
              onClick={(e) => {
                e.preventDefault();
                // Сначала снимаем слой меню, потом действие: действие может само уйти в
                // историю (открыть шторку, перейти на экран), и порядок записей не должен
                // перепутаться.
                dismiss();
                window.setTimeout(item.onSelect, 0);
              }}
            >
              <span className={styles.icon}>{item.icon}</span>
              <span className={styles.label}>{item.label}</span>
              {item.hint !== undefined && (
                <span className={styles.hint}>{item.hint}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** Докуда меню видно: на телефоне низ окна закрывают нижние вкладки. */
function visibleBottom(): number {
  let bottom = window.innerHeight;
  for (const bar of document.querySelectorAll("[data-bottom-bar]")) {
    const rect = bar.getBoundingClientRect();
    if (rect.height > 0) {
      bottom = Math.min(bottom, rect.top);
    }
  }
  return bottom;
}
