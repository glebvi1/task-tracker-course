import type { JSX } from "react";

// Иконки — только тонкие линейные контуры (`stroke-width: 1.5`), никаких заливок:
// в тёмной теме залитая иконка читается как кнопка и перетягивает внимание со строки.
// Размер задаётся снаружи через `font-size` родителя (`width: 1em`), цвет — `currentColor`.

const base = {
  width: "1em",
  height: "1em",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

// ─── Разделы навигации ─────────────────────────────────────────────────────────

export function IconPlan(): JSX.Element {
  return (
    <svg {...base}>
      <rect height="16" rx="2" width="18" x="3" y="5" />
      <path d="M3 10h18M8 3v4M16 3v4" />
      <path d="m9.5 14.5 1.6 1.6 3.4-3.4" />
    </svg>
  );
}

export function IconProjects(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M3 7a2 2 0 0 1 2-2h3.6l1.8 2.2H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

export function IconMentor(): JSX.Element {
  return (
    <svg {...base}>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" />
    </svg>
  );
}

/** Настройки. Шестерёнка о шести зубцах: восемь на 18 пикселях сливаются в круг. */
export function IconSettings(): JSX.Element {
  return (
    <svg {...base}>
      <path
        d="M20.4 9.9v4.2l-2.2-.5-1.6 2.8 1.6 1.6-3.8 2.2-.6-2.2h-3.6l-.6 2.2
           -3.8-2.2 1.6-1.6-1.6-2.8-2.2.5V9.9l2.2.5 1.6-2.8-1.6-1.6 3.8-2.2
           .6 2.2h3.6l.6-2.2 3.8 2.2-1.6 1.6 1.6 2.8z"
      />
      <circle cx="12" cy="12" r="3.1" />
    </svg>
  );
}

// ─── Действия ──────────────────────────────────────────────────────────────────

export function IconPlus(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function IconClose(): JSX.Element {
  return (
    <svg {...base}>
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

export function IconCheck(): JSX.Element {
  return (
    <svg {...base} strokeWidth={2}>
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  );
}

export function IconTrash(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M4 7h16M9.5 7V5.5A1.5 1.5 0 0 1 11 4h2a1.5 1.5 0 0 1 1.5 1.5V7" />
      <path d="M6.5 7 7.4 19a2 2 0 0 0 2 1.9h5.2a2 2 0 0 0 2-1.9L17.5 7" />
    </svg>
  );
}

export function IconClock(): JSX.Element {
  return (
    <svg {...base}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}

export function IconBell(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M6.5 10a5.5 5.5 0 0 1 11 0c0 4 1.5 5.5 1.5 5.5H5s1.5-1.5 1.5-5.5" />
      <path d="M10.2 19a2 2 0 0 0 3.6 0" />
    </svg>
  );
}

/** Календарь — иконка поля даты. Тонкая рамка с двумя ушками, без сетки дней: в 16px она бы слиплась. */
export function IconCalendar(): JSX.Element {
  return (
    <svg {...base}>
      <rect height="16" rx="2" width="18" x="3" y="5" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </svg>
  );
}

export function IconArrowRight(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

export function IconArrowLeft(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M19 12H5M11 18l-6-6 6-6" />
    </svg>
  );
}

export function IconChevronDown(): JSX.Element {
  return (
    <svg {...base}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function IconLogout(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M14 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
      <path d="M10 8.5 6.5 12 10 15.5M6.5 12H16" />
    </svg>
  );
}

// ─── Слушать: раздел и плеер ───────────────────────────────────────────────────

/** Раздел «Слушать». Дуга и две чашки — без проводов и деталей, которые в 18px слиплись бы. */
export function IconHeadphones(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M4 17.5V12a8 8 0 0 1 16 0v5.5" />
      <rect height="7" rx="1.5" width="4" x="3.5" y="13.5" />
      <rect height="7" rx="1.5" width="4" x="16.5" y="13.5" />
    </svg>
  );
}

/**
 * Воспроизведение. Треугольник контурный, как всё в системе: в главной кнопке плеера он
 * стоит внутри акцентной заливки, и заливку несёт кнопка, а не иконка. Сдвинут вправо от
 * центра рамки — так его оптический центр совпадает с центром кнопки.
 */
export function IconPlay(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M8 5.6v12.8a.9.9 0 0 0 1.4.8l10-6.4a.9.9 0 0 0 0-1.5l-10-6.4a.9.9 0 0 0-1.4.7z" />
    </svg>
  );
}

export function IconPause(): JSX.Element {
  return (
    <svg {...base}>
      <rect height="14" rx="1" width="3.5" x="6.5" y="5" />
      <rect height="14" rx="1" width="3.5" x="14" y="5" />
    </svg>
  );
}

/**
 * Назад на 15 секунд. Цифры нарисованы линиями, а не `<text>`: текст в SVG — это заливка
 * чужим шрифтом, и рядом с контурной стрелкой он читался бы жирной кляксой.
 */
export function IconBack15(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M4 13a8 8 0 1 0 2.34-5.66L4 9.5" />
      <path d="M4 6.5v3h3" />
      <path d="M8.8 11.2 10.5 10v6" />
      <path d="M16 10h-3l-.3 2.6c.4-.3.9-.4 1.4-.4a1.9 1.9 0 0 1 0 3.8c-.7 0-1.3-.3-1.6-.8" />
    </svg>
  );
}

/** Вперёд на 15 секунд — зеркало `IconBack15`; цифры не зеркалятся. */
export function IconForward15(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M20 13a8 8 0 1 1-2.34-5.66L20 9.5" />
      <path d="M20 6.5v3h-3" />
      <path d="M8.8 11.2 10.5 10v6" />
      <path d="M16 10h-3l-.3 2.6c.4-.3.9-.4 1.4-.4a1.9 1.9 0 0 1 0 3.8c-.7 0-1.3-.3-1.6-.8" />
    </svg>
  );
}

/** Остановка записи голосового вывода. */
export function IconStop(): JSX.Element {
  return (
    <svg {...base}>
      <rect height="11" rx="2" width="11" x="6.5" y="6.5" />
    </svg>
  );
}

/** Микрофон — голосовой вывод. Заменяет эмодзи 🎤 из задания: эмодзи в интерфейсе нет. */
export function IconMic(): JSX.Element {
  return (
    <svg {...base}>
      <rect height="11" rx="3" width="6" x="9" y="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6" />
    </svg>
  );
}

// ─── Слушать: выпуск на устройстве ─────────────────────────────────────────────

export function IconDownload(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14" />
    </svg>
  );
}

/**
 * Скачано. Галочка над той же чертой, что у `IconDownload`, а не в круге: переход
 * «скачать → скачано» меняет только знак над чертой, а круг в системе занят маркером выбора
 * режима планирования. От `IconCheck` («сделана») её отличает черта — «лежит на устройстве».
 */
export function IconDownloaded(): JSX.Element {
  return (
    <svg {...base}>
      <path d="m7.5 10.5 3 3 6-6.5M5 19.5h14" />
    </svg>
  );
}

export function IconUpload(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M12 15.5v-11M7 9l5-5 5 5M5 19.5h14" />
    </svg>
  );
}

/** Нет сети. Облако, а не антенна: пропадает не Wi-Fi, а связь с сервером вообще. */
export function IconCloudOff(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M8.5 18.5a4.5 4.5 0 0 1-.9-8.9 5.5 5.5 0 0 1 10.5 1.4 3.75 3.75 0 0 1-.6 7.5z" />
      <path d="m4 4 16 16" />
    </svg>
  );
}

/**
 * Заглушка обложки: волна звука. Рисуется третичным на `control` — без градиентов и без
 * «фирменной» картинки, которая спорила бы с настоящими обложками соседних строк.
 */
export function IconCover(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M5 10.5v3M8.5 8v8M12 5v14M15.5 8.5v7M19 10.5v3" />
    </svg>
  );
}

/** Счётчик выводов у выпуска. Лист с тремя строками — вместо эмодзи 📝. */
export function IconNote(): JSX.Element {
  return (
    <svg {...base}>
      <rect height="16" rx="2" width="14" x="5" y="4" />
      <path d="M8.5 9h7M8.5 12.5h7M8.5 16h4" />
    </svg>
  );
}

// ─── Слушать: действия ─────────────────────────────────────────────────────────

/** Меню «⋯». Точки — окружности радиусом 1 с обводкой: визуально точка, формально контур. */
export function IconMore(): JSX.Element {
  return (
    <svg {...base}>
      <circle cx="5.5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="18.5" cy="12" r="1" />
    </svg>
  );
}

export function IconSearch(): JSX.Element {
  return (
    <svg {...base}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.4-4.4" />
    </svg>
  );
}

export function IconLink(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M10 13.5a4 4 0 0 0 5.7.3l3-3a4 4 0 0 0-5.7-5.6l-1.4 1.4" />
      <path d="M14 10.5a4 4 0 0 0-5.7-.3l-3 3a4 4 0 0 0 5.7 5.6l1.4-1.4" />
    </svg>
  );
}

/** «Вставить» из буфера обмена — планшет с зажимом. */
export function IconPaste(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M9 4.5H7a2 2 0 0 0-2 2V19a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6.5a2 2 0 0 0-2-2h-2" />
      <rect height="3" rx="1" width="6" x="9" y="3" />
    </svg>
  );
}

export function IconCopy(): JSX.Element {
  return (
    <svg {...base}>
      <rect height="11.5" rx="2" width="11.5" x="8.5" y="8.5" />
      <path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5" />
    </svg>
  );
}

export function IconEdit(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M4 20l1-4L16.2 4.8a2.1 2.1 0 0 1 3 3L8 19z" />
      <path d="m14.5 6.5 3 3" />
    </svg>
  );
}

/** «Открыть оригинал» — уход на сайт источника. */
export function IconExternal(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4.5" />
    </svg>
  );
}

/** «Повторить» — обработку выпуска, расшифровку, загрузку. */
export function IconRetry(): JSX.Element {
  return (
    <svg {...base}>
      <path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.5" />
      <path d="M20 3.5v5h-5" />
    </svg>
  );
}
