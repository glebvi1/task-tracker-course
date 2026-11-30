import {
  type JSX,
  type PointerEvent,
  type ReactNode,
  type TransitionEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { typing } from "#src/ui/dismiss.ts";
import { useNarrow } from "#src/ui/pointer.ts";

import styles from "./Sheet.module.scss";
import { IconClose } from "./icon.tsx";

// На десктопе деталь занимает правую колонку, на телефоне — весь видимый экран.
// Мобильный жест закрытия остаётся на отдельной ручке, чтобы не мешать прокрутке и вводу.
/** Протяг вниз, который считается намеренным закрытием. */
const CLOSE_SHIFT = 100;

/**
 * Сколько шторка не принимает клики по фону после появления. Ровно столько идёт движение
 * (`$slow` = 0.3s), и всё это время фон уже растянут на весь экран: второй тап быстрого
 * двойного тапа по строке задачи прилетал бы в него и захлопывал карточку, которую первый
 * тап только что открыл.
 */
const BACKDROP_GUARD_MS = 320;

export function Sheet({
  head,
  foot,
  children,
  onClose,
}: {
  /** Шапка: не скроллится и остаётся на виду вместе с ручкой и крестиком. */
  head: ReactNode;
  /** Подвал: тоже не скроллится — место для действия над всей карточкой. */
  foot?: ReactNode;
  children: ReactNode;
  onClose: () => void;
}): JSX.Element {
  const layerRef = useRef<HTMLElement>(null);
  const grabbedRef = useRef<number | null>(null);
  const shownAtRef = useRef(0);
  const settledRef = useRef(false);
  const titleId = useId();
  const narrow = useNarrow();
  const [shown, setShown] = useState(false);
  const [closing, setClosing] = useState(false);

  const close = useCallback(() => {
    setClosing(true);
  }, []);

  const finish = useCallback(() => {
    // Событие перехода и резервный таймер могут завершиться до размонтирования родителем.
    if (settledRef.current) {
      return;
    }
    settledRef.current = true;
    onClose();
  }, [onClose]);

  // Клик по фону закрывает карточку — но не в первые мгновения после её появления.
  function onBackdrop(): void {
    if (performance.now() - shownAtRef.current < BACKDROP_GUARD_MS) {
      return;
    }
    close();
  }

  // Отдельный кадр до перехода: если поставить конечное положение сразу, браузер сведёт
  // старт и финиш в одно вычисление стилей, и шторка появится без движения.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      shownAtRef.current = performance.now();
      setShown(true);
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, []);

  // Фокус уходит на саму шторку, а не на первое поле: карточку открывают прочитать, и
  // каретка в названии предложила бы переименовать задачу, о чём никто не просил.
  useEffect(() => {
    layerRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      // Escape внутри поля принадлежит полю: там он отменяет правку названия или записи
      // лога. Без этой проверки одна клавиша делала бы два дела сразу — отменяла правку и
      // захлопывала карточку, ради которой её и открыли.
      if (e.key === "Escape" && !typing(e.target)) {
        close();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [close]);

  // При уменьшенном движении браузер может не прислать `transitionend`.
  useEffect(() => {
    if (!closing) {
      return;
    }
    const timer = window.setTimeout(finish, 350);
    return () => {
      window.clearTimeout(timer);
    };
  }, [closing, finish]);

  function onSettled(e: TransitionEvent<HTMLElement>): void {
    if (
      closing &&
      e.target === e.currentTarget &&
      e.propertyName === "transform"
    ) {
      finish();
    }
  }

  function onGrab(e: PointerEvent<HTMLDivElement>): void {
    e.currentTarget.setPointerCapture(e.pointerId);
    grabbedRef.current = e.clientY;
  }

  function onRelease(e: PointerEvent<HTMLDivElement>): void {
    const from = grabbedRef.current;
    if (from === null) {
      return;
    }
    grabbedRef.current = null;
    // Протяг вниз — привычный жест «убрать»: доводить шторку до самого дна руками не нужно.
    if (e.clientY - from > CLOSE_SHIFT) {
      close();
    }
  }

  // Системный жест (зум, свайп «назад») отменяет указатель, не доводя его до `pointerup`.
  // Следующее касание не должно наследовать начальную точку отменённого жеста.
  function onCancel(): void {
    grabbedRef.current = null;
  }

  const open = shown && !closing;
  const cls = [styles.sheet, open ? styles._on : ""].filter(Boolean).join(" ");

  return (
    <div className={styles.root}>
      <div
        className={open ? `${styles.backdrop} ${styles._on}` : styles.backdrop}
        onClick={onBackdrop}
      />
      <section
        ref={layerRef}
        className={cls}
        aria-labelledby={titleId}
        aria-modal
        role="dialog"
        tabIndex={-1}
        onTransitionEnd={onSettled}
      >
        <header className={styles.head}>
          {narrow && (
            <div
              className={styles.grip}
              title="Потяните вниз, чтобы закрыть"
              onPointerCancel={onCancel}
              onPointerDown={onGrab}
              onPointerUp={onRelease}
            >
              <span className={styles.gripBar} />
            </div>
          )}
          <div className={styles.headRow}>
            <div className={styles.headMain} id={titleId}>
              {head}
            </div>
            <button
              className={styles.close}
              aria-label="Закрыть"
              type="button"
              onClick={close}
            >
              <IconClose />
            </button>
          </div>
        </header>

        <div className={styles.body}>
          <div className={styles.bodyColumn}>{children}</div>
        </div>

        {foot !== undefined && (
          <footer className={styles.foot}>
            <div className={styles.footRow}>{foot}</div>
          </footer>
        )}
      </section>
    </div>
  );
}
