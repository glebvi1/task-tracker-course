import {
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
  useLayoutEffect,
  useRef,
} from "react";

import styles from "./InlineText.module.scss";

/**
 * Текст, который и есть поле ввода: прозрачная авторастущая `textarea`, в покое
 * неотличимая от обычного текста.
 *
 * Смысл именно в том, что поле здесь всегда, а не подменяет собой текст по клику.
 * Одиночный клик тогда обрабатывает браузер: каретка встаёт ровно в точку клика, без
 * задержки и без таймера, различающего одинарный клик и двойной. Геометрия между чтением
 * и правкой не меняется, потому что меняться нечему — элемент один и тот же.
 *
 * Клавиши компонент не толкует: у заголовка и у абзаца они разные (`Enter` сохраняет
 * против `Enter` переносит строку), и общего правила тут нет.
 */
export function InlineText({
  value,
  onChange,
  onKeyDown,
  onBlur,
  onFocus,
  onMouseDown,
  readOnly = false,
  maxLength,
  className,
  label,
}: {
  value: string;
  onChange: (text: string) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  onBlur?: () => void;
  onFocus?: () => void;
  onMouseDown?: (e: MouseEvent<HTMLTextAreaElement>) => void;
  readOnly?: boolean;
  maxLength?: number;
  className?: string;
  /** Доступное имя: видимой подписи у текста, притворяющегося полем, нет. */
  label?: string;
}): JSX.Element {
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  // Высота гонится за содержимым, чтобы полоса прокрутки внутри строки не появлялась
  // никогда. Перед замером высота сбрасывается: `scrollHeight` не уменьшается сам, пока
  // элемент выше своего текста.
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (field === null) {
      return;
    }
    field.style.height = "auto";
    field.style.height = `${String(field.scrollHeight)}px`;
  }, [value]);

  const cls = [styles.root, className].filter(Boolean).join(" ");

  return (
    <textarea
      ref={fieldRef}
      className={cls}
      aria-label={label}
      maxLength={maxLength}
      readOnly={readOnly}
      rows={1}
      value={value}
      onBlur={onBlur}
      onChange={(e) => {
        onChange(e.target.value);
      }}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onMouseDown={onMouseDown}
    />
  );
}
