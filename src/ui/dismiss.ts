import { type RefObject, useEffect } from "react";

export type DismissReason = "escape" | "outside";

/**
 * Закрытие всплывающего слоя: Escape и указатель вне слоя. Правило одно на всю систему,
 * поэтому живёт отдельным примитивом — иначе один поповер закрывался бы не так, как соседний.
 *
 * `onDismiss` должен быть стабильным (`useCallback`), иначе подписка пересоздаётся на каждый
 * рендер родителя.
 */
/**
 * Печатает ли человек прямо сейчас. Нужно там, где слой слушает клавиши глобально: Escape и
 * стрелки внутри поля принадлежат полю, а не слою. Без этой проверки Escape в редактируемой
 * записи лога отменял бы правку и заодно захлопывал карточку.
 */
export function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA"
  );
}

export function useDismiss(
  layer: RefObject<HTMLElement | null>,
  active: boolean,
  onDismiss: (reason: DismissReason) => void,
  detached?: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!active) {
      return;
    }

    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") {
        // Верхний поповер забирает первый Escape себе. Иначе та же клавиша доезжала до
        // шторки задачи и закрывала сразу оба слоя.
        e.preventDefault();
        e.stopImmediatePropagation();
        onDismiss("escape");
      }
    }

    function onPointer(e: MouseEvent): void {
      const node = layer.current;
      const separate = detached?.current;
      const target = e.target;
      if (
        node !== null &&
        target instanceof Node &&
        !node.contains(target) &&
        separate?.contains(target) !== true
      ) {
        onDismiss("outside");
      }
    }

    window.addEventListener("keydown", onKey, true);
    // `mousedown`, а не `click`: иначе нажатие по самому триггеру внутри слоя закрыло бы
    // слой раньше, чем сработал бы обработчик кнопки, и поповер мигал бы вместо закрытия.
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [layer, detached, active, onDismiss]);
}
