import {
  type CSSProperties,
  type JSX,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import type { Day } from "#src/domain/model.ts";
import { addDays, isDay, moscowDay, weekStart } from "#src/domain/time.ts";

import styles from "./DateField.module.scss";
import { type DismissReason, useDismiss } from "./dismiss.ts";
import { IconArrowLeft, IconArrowRight, IconCalendar } from "./icon.tsx";

// Поле даты со своим календарём. Нативный `input[type=date]` рисует браузер: чужая иконка,
// чужой шрифт и светлый попап поверх тёмной темы — в «Космосе» это выглядит вставкой из
// другого приложения. Здесь всё на токенах темы и без внешних зависимостей.
export function DateField({
  value,
  onChange,
  placeholder = "не задано",
  title,
}: {
  value: Day | null;
  onChange: (day: Day | null) => void;
  /** Подпись пустого поля: «не задано», «начало», «конец». */
  placeholder?: string;
  title?: string;
}): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  const today = moscowDay();
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<CSSProperties>({});
  const [month, setMonth] = useState<Day>(() => monthOf(value ?? today));

  const close = useCallback((reason: DismissReason) => {
    restoreFocusRef.current = reason === "escape";
    setOpen(false);
  }, []);
  useDismiss(layerRef, open, close, sheetRef);

  useLayoutEffect(() => {
    if (open) {
      sheetRef.current?.querySelector("button")?.focus();
      return;
    }
    if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    function closeOnShift(): void {
      restoreFocusRef.current = false;
      setOpen(false);
    }
    window.addEventListener("scroll", closeOnShift, true);
    window.addEventListener("resize", closeOnShift);
    window.visualViewport?.addEventListener("resize", closeOnShift);
    return () => {
      window.removeEventListener("scroll", closeOnShift, true);
      window.removeEventListener("resize", closeOnShift);
      window.visualViewport?.removeEventListener("resize", closeOnShift);
    };
  }, [open]);

  function onTrigger(): void {
    // Календарь всегда открывается на месяце выбранного дня, а не там, где его закрыли
    // прошлый раз: иначе после правки соседнего поля человек видит чужой месяц.
    setMonth(monthOf(value ?? today));
    // Направление выбирается в момент открытия: то же поле в невысокой шторке стоит у
    // нижней кромки экрана, и календарь, раскрытый вниз, упёрся бы в неё. По горизонтали
    // то же самое: календарь шире поля, и у правой кромки экрана колонку «вс» стало бы
    // не нажать — там он прижимается к правому краю поля, а не к левому.
    const box = triggerRef.current?.getBoundingClientRect();
    if (box !== undefined && !open) {
      setPlacement(place(box));
    }
    restoreFocusRef.current = false;
    setOpen(!open);
  }

  function pick(day: Day): void {
    restoreFocusRef.current = true;
    onChange(day);
    setOpen(false);
  }

  return (
    <div ref={layerRef} className={styles.root}>
      <button
        ref={triggerRef}
        className={styles.trigger}
        title={title}
        type="button"
        onClick={onTrigger}
      >
        <span className={styles.icon}>
          <IconCalendar />
        </span>
        <span className={value === null ? styles.blank : styles.value}>
          {value === null ? placeholder : humanDay(value)}
        </span>
      </button>

      {open &&
        createPortal(
          <div ref={sheetRef} className={styles.sheet} style={placement}>
            <div className={styles.head}>
              <button
                className={styles.step}
                aria-label="Предыдущий месяц"
                type="button"
                onClick={() => {
                  setMonth(shiftMonth(month, -1));
                }}
              >
                <IconArrowLeft />
              </button>
              <span className={styles.month}>{monthLabel(month)}</span>
              <button
                className={styles.step}
                aria-label="Следующий месяц"
                type="button"
                onClick={() => {
                  setMonth(shiftMonth(month, 1));
                }}
              >
                <IconArrowRight />
              </button>
            </div>

            <div className={styles.weekdays}>
              {WEEKDAYS.map((w) => (
                <span key={w} className={styles.weekday}>
                  {w}
                </span>
              ))}
            </div>

            <div className={styles.grid}>
              {monthGrid(month).map((day) => (
                <button
                  key={day}
                  className={cellClass(day, month, value, today)}
                  type="button"
                  onClick={() => {
                    pick(day);
                  }}
                >
                  {Number(day.slice(8))}
                </button>
              ))}
            </div>

            <div className={styles.foot}>
              <button
                className={styles.action}
                type="button"
                onClick={() => {
                  pick(today);
                }}
              >
                Сегодня
              </button>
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
          </div>,
          portalHost(layerRef.current),
        )}
    </div>
  );
}

const WEEKDAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];

/**
 * Высота поповера с запасом: сетка из шести недель, шапка месяца и две кнопки внизу.
 * Меряется не сам поповер, а его будущее место — на момент выбора направления его ещё
 * нет в разметке.
 */
const POPOVER_HEIGHT = 320;

/** Ширина поповера — та же, что в `.sheet`: по ней решают, в какую сторону его раскрывать. */
const POPOVER_WIDTH = 246;

interface Box {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

interface Viewport {
  readonly height: number;
  readonly width: number;
}

function place(
  box: Box,
  viewport: Viewport = {
    height: window.innerHeight,
    width: window.innerWidth,
  },
): CSSProperties {
  const vertical =
    box.bottom + 6 + POPOVER_HEIGHT <= viewport.height
      ? { top: box.bottom + 6 }
      : { bottom: viewport.height - box.top + 4 };
  const horizontal =
    box.left + POPOVER_WIDTH <= viewport.width
      ? { left: box.left }
      : { right: viewport.width - box.right };
  return { ...vertical, ...horizontal };
}

function portalHost(layer: HTMLDivElement | null): Element {
  return layer?.closest("[role=dialog]") ?? document.body;
}

// Месяцы в именительном падеже — для шапки календаря. В `#src/domain/time.ts` список
// хранится в родительном («25 июля»), и в заголовке он звучал бы обрывком фразы.
const MONTHS = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
];

function cellClass(
  day: Day,
  month: Day,
  value: Day | null,
  today: Day,
): string {
  const marks = [
    styles.cell,
    day.slice(0, 7) === month.slice(0, 7) ? "" : styles._outside,
    day === today ? styles._today : "",
    day === value ? styles._on : "",
  ];
  return marks.filter(Boolean).join(" ");
}

/** Шесть недель с понедельника: сетка не должна менять высоту от месяца к месяцу. */
function monthGrid(month: Day): Day[] {
  const first = weekStart(month);
  return Array.from({ length: 42 }, (_, i) => addDays(first, i));
}

function monthOf(day: Day): Day {
  return `${day.slice(0, 7)}-01`;
}

function shiftMonth(month: Day, step: number): Day {
  const index = Number(month.slice(5, 7)) - 1 + step;
  const year = Number(month.slice(0, 4)) + Math.floor(index / 12);
  const inYear = ((index % 12) + 12) % 12;
  const shifted = `${pad(year, 4)}-${pad(inYear + 1, 2)}-01`;
  // Переход через год — арифметика, но собранная строка всё равно проверяется: день,
  // который не разбирается, не должен молча уехать в сетку календаря.
  return isDay(shifted) ? shifted : month;
}

function monthLabel(month: Day): string {
  const name = MONTHS[Number(month.slice(5, 7)) - 1] ?? "";
  return `${name} ${month.slice(0, 4)}`;
}

/** `2026-07-25` → `25.07.2026`: моноширинная запись, одинаковой ширины в любом месяце. */
function humanDay(day: Day): string {
  return `${day.slice(8)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
}

function pad(x: number, width: number): string {
  return String(x).padStart(width, "0");
}

export const onlyForTesting = { place };
