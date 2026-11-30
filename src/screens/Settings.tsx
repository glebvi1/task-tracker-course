import { type ChangeEvent, type JSX, useEffect, useRef, useState } from "react";

import type { OwnerContext } from "#src/domain/model.ts";
import { dayLabel, weekLabel } from "#src/domain/time.ts";
import { usePlanning, weekPicked } from "#src/store/planning.tsx";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { Button } from "#src/ui/Button.tsx";
import { Section } from "#src/ui/Section.tsx";
import { typing } from "#src/ui/dismiss.ts";
import {
  IconClose,
  IconPlan,
  IconProjects,
  IconSettings,
  IconTrash,
} from "#src/ui/icon.tsx";

import { PlanTally } from "./PlanTally.tsx";
import styles from "./Settings.module.scss";
import { textFiles, wordsLabel } from "./material.ts";

// Настройки — модальный эпизод, а не четвёртый раздел приложения: открыл, поправил, закрыл.
// Поэтому окно, а не маршрут: возвращаться сюда кнопкой «назад» незачем, а `/settings`
// в истории мешал бы ходить по проектам.

type Tab = "planning" | "self";

const TAB_KEY = "tracker.settings.tab";

/**
 * `name` — короткое имя в списке слева, `title` — заголовок раздела. Они разные: в списке
 * важна узнаваемость с одного взгляда, в шапке — точность. Одинаковыми они дали бы одно и
 * то же слово дважды в двадцати сантиметрах друг от друга.
 */
const TABS: readonly {
  id: Tab;
  name: string;
  title: string;
  icon: JSX.Element;
}[] = [
  {
    id: "planning",
    name: "Планирование",
    title: "Планирование недели и дня",
    icon: <IconPlan />,
  },
  {
    id: "self",
    name: "Про меня",
    title: "Личные заметки и материалы",
    icon: <IconProjects />,
  },
];

export function Settings({ onClose }: { onClose: () => void }): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>(storedTab);
  const [shown, setShown] = useState(false);

  // Отдельный кадр до перехода: поставив конечное положение сразу, браузер сведёт старт и
  // финиш в одно вычисление стилей, и окно появится без движения. Тот же приём, что в Sheet.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setShown(true);
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, []);

  // Фокус на само окно, а не на поле: настройки открывают посмотреть, и каретка в «про
  // меня» предложила бы писать, о чём никто не просил.
  useEffect(() => {
    layerRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      // Escape внутри поля принадлежит полю. Без этой проверки одна клавиша делала бы два
      // дела сразу — бросала правку текста и захлопывала окно.
      if (e.key === "Escape" && !typing(e.target)) {
        onClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  function choose(next: Tab): void {
    setTab(next);
    // Открывают настройки обычно за тем же, за чем открывали в прошлый раз.
    window.localStorage.setItem(TAB_KEY, next);
  }

  const current = TABS.find((t) => t.id === tab) ?? TABS[0];

  return (
    <div className={styles.root}>
      <div
        className={shown ? `${styles.backdrop} ${styles._on}` : styles.backdrop}
        onClick={onClose}
      />
      <div
        ref={layerRef}
        className={shown ? `${styles.dialog} ${styles._on}` : styles.dialog}
        aria-label="Настройки"
        aria-modal
        role="dialog"
        tabIndex={-1}
      >
        <nav className={styles.nav}>
          <span className={styles.navTitle}>
            <IconSettings />
            Настройки
          </span>
          {TABS.map((item) => (
            <button
              key={item.id}
              className={
                item.id === tab
                  ? `${styles.navLink} ${styles._on}`
                  : styles.navLink
              }
              aria-pressed={item.id === tab}
              type="button"
              onClick={() => {
                choose(item.id);
              }}
            >
              <span className={styles.navIcon}>{item.icon}</span>
              {item.name}
            </button>
          ))}
        </nav>

        <div className={styles.main}>
          <div className={styles.head}>
            <div className={styles.headCopy}>
              <span className={styles.eyebrow}>Настройки</span>
              <h2 className={styles.headTitle}>{current.title}</h2>
            </div>
            <button
              className={styles.close}
              aria-label="Закрыть"
              type="button"
              onClick={onClose}
            >
              <IconClose />
            </button>
          </div>
          <div className={styles.body}>
            {tab === "planning" && <PlanningTab onClose={onClose} />}
            {tab === "self" && <SelfTab />}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Планирование ──────────────────────────────────────────────────────────────

function PlanningTab({ onClose }: { onClose: () => void }): JSX.Element {
  const { today, tomorrow, tasks } = useSnapshot();
  const planning = usePlanning();
  const inWeek = weekPicked(tasks, today).size;

  function start(goal: "week" | "day"): void {
    planning.start(goal);
    // Выбирать задачи через модалку невозможно — оставлять её открытой значит требовать
    // второго клика ни за чем.
    onClose();
  }

  return (
    <>
      <p className={styles.lead}>
        Выберите период — рядом с задачами появятся маркеры для планирования.
      </p>

      {planning.goal === null ? (
        <>
          <div className={styles.planRow}>
            <button
              className={styles.planCard}
              type="button"
              onClick={() => {
                start("week");
              }}
            >
              <span className={styles.planMark}>
                <IconPlan />
              </span>
              <strong>Планировать неделю</strong>
              <span className={styles.planDate}>{weekLabel(today)}</span>
              <small>Выбрать задачи на неделю · уже в плане: {inWeek}</small>
            </button>
            <button
              className={styles.planCard}
              type="button"
              onClick={() => {
                start("day");
              }}
            >
              <span className={styles.planMark}>
                <IconPlan />
              </span>
              <strong>Планировать день</strong>
              <span className={styles.planDate}>{dayLabel(tomorrow)}</span>
              <small>Собрать план на завтра</small>
            </button>
          </div>
          <div className={styles.planNote}>
            <span>Как это работает</span>
            <ol>
              <li>Запустите режим недели или дня.</li>
              <li>Отметьте задачи и группы проектов.</li>
              <li>Завершите выбор в панели планирования.</li>
            </ol>
          </div>
        </>
      ) : (
        // Две точки входа в одно состояние путают сильнее, чем помогает вторая кнопка:
        // пока режим идёт, здесь только выход из него.
        <div className={styles.planLive}>
          <span className={styles.planIcon}>
            <IconPlan />
          </span>
          <span className={styles.planText}>
            Идёт планирование{" "}
            {planning.goal === "week"
              ? `недели ${weekLabel(planning.week)}`
              : `на ${dayLabel(planning.day)}`}
            {planning.goal === "day" &&
              planning.picked.size > 0 &&
              ` · выбрано ${String(planning.picked.size)}`}
          </span>
          {planning.goal === "week" && <PlanTally changes={planning.changes} />}
          <Button variant="ghost" onClick={planning.stop}>
            Отмена
          </Button>
        </div>
      )}
    </>
  );
}

// ─── Контекст про меня ─────────────────────────────────────────────────────────

/** Сколько ждём после последнего нажатия клавиши, прежде чем сохранить заметку. */
const SAVE_DELAY_MS = 800;

function SelfTab(): JSX.Element {
  const { ownerNote, ownerFiles } = useSnapshot();
  const { saveOwnerNote } = useStore();
  const [text, setText] = useState(ownerNote);
  const [saved, setSaved] = useState(false);
  // Последнее несохранённое значение — для сброса при размонтировании. В замыкании эффекта
  // уборки лежал бы текст на момент ЗАПУСКА эффекта, а не последний набранный.
  const pendingRef = useRef<string | null>(null);

  // Кнопки «Сохранить» в системе нет нигде — ни у названия задачи, ни у записи лога.
  // Здесь её тоже нет: правка уезжает сама, а о том, что уехала, сообщает одно слово.
  //
  // Сравниваем по обрезанному тексту: сервер тримит и возвращает обрезанное, а поле — нет.
  // Без этого завершающий перевод строки навсегда оставлял бы значения расходящимися, и
  // каждый ввод стоил бы второго запроса.
  useEffect(() => {
    if (text.trim() === ownerNote.trim()) {
      pendingRef.current = null;
      return;
    }
    pendingRef.current = text;
    const timer = setTimeout(() => {
      void (async () => {
        // Флаг успеха, а не «запрос вернулся»: при отказе стор глотает исключение и ставит
        // плашку, и слово «сохранено» рядом с красной плашкой было бы прямым враньём.
        const ok = await saveOwnerNote(text);
        pendingRef.current = null;
        setSaved(ok);
      })();
    }, SAVE_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [text, ownerNote, saveOwnerNote]);

  // Окно закрыли (или переключили раздел) раньше, чем сработал таймер, — дописанное нельзя
  // терять: это единственный способ записи, и пропажа была бы молчаливой. Отправляем то, что
  // не успело уехать. Компонента к этому моменту уже нет, поэтому состояние не трогаем.
  useEffect(() => {
    return () => {
      const unsent = pendingRef.current;
      if (unsent !== null) {
        void saveOwnerNote(unsent);
      }
    };
  }, [saveOwnerNote]);

  // Отметка «сохранено» гаснет сама: она подтверждает действие, а не описывает состояние.
  useEffect(() => {
    if (!saved) {
      return;
    }
    const timer = setTimeout(() => {
      setSaved(false);
    }, 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [saved]);

  const live = ownerFiles.filter((f) => f.enabled);
  const chars = text.length + live.reduce((sum, f) => sum + f.chars, 0);

  return (
    <>
      <Section title="Заметка">
        <p className={styles.lead}>
          Личные заметки: кто вы, чем заняты, что для вас важно.
        </p>
        <textarea
          className={styles.area}
          aria-label="Заметка о себе"
          placeholder="Меня зовут… Я занимаюсь… «БГ» и «Гироскоп» — это один и тот же проект…"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
        />
        <div className={styles.meta}>
          <span className={styles.chars}>
            объём заметок: {wordsLabel(chars)}
          </span>
          <span
            className={saved ? `${styles.saved} ${styles._on}` : styles.saved}
          >
            сохранено
          </span>
        </div>
      </Section>

      <Section title="Материалы">
        <p className={styles.lead}>
          Файлы про тебя целиком: резюме, цели года, что угодно. Принимаем .txt
          и .md.
        </p>
        {ownerFiles.length === 0 ? (
          <p className={styles.blank}>пока пусто</p>
        ) : (
          <div className={styles.files}>
            {ownerFiles.map((f) => (
              <FileRow key={f.id} item={f} />
            ))}
          </div>
        )}
        <FileAdder />
      </Section>
    </>
  );
}

function FileRow({ item }: { item: OwnerContext }): JSX.Element {
  const { deleteOwnerFile } = useStore();
  return (
    <div
      className={item.enabled ? styles.file : `${styles.file} ${styles._off}`}
    >
      {/* Выключить дешевле, чем удалить: лишнее убирают из промпта, не теряя материал. */}

      <span className={styles.fileName} title={item.name}>
        {item.name}
      </span>
      <span className={styles.fileSize}>{wordsLabel(item.chars)}</span>
      <button
        className={styles.fileDrop}
        aria-label="Убрать материал"
        title="Убрать материал"
        type="button"
        onClick={() => {
          void deleteOwnerFile(item.id);
        }}
      >
        <IconTrash />
      </button>
    </div>
  );
}

function FileAdder(): JSX.Element {
  const { addOwnerFile } = useStore();
  const [busy, setBusy] = useState(false);
  const pickerRef = useRef<HTMLInputElement>(null);

  function onPicked(e: ChangeEvent<HTMLInputElement>): void {
    const chosen = textFiles(e.target.files);
    // Значение сбрасываем сразу: иначе повторный выбор того же файла не даст `change`.
    e.target.value = "";
    if (chosen.length === 0) {
      return;
    }
    setBusy(true);
    void (async () => {
      // Последовательно: отказ по одному файлу должен назвать себя, а не утонуть среди
      // одновременных ответов.
      for (const file of chosen) {
        await addOwnerFile(file);
      }
      setBusy(false);
    })();
  }

  return (
    <div className={styles.add}>
      <input
        ref={pickerRef}
        className={styles.picker}
        accept=".txt,.md,text/plain,text/markdown"
        multiple
        type="file"
        onChange={onPicked}
      />
      <Button
        disabled={busy}
        onClick={() => {
          pickerRef.current?.click();
        }}
      >
        Приложить файл
      </Button>
    </div>
  );
}

function storedTab(): Tab {
  return window.localStorage.getItem(TAB_KEY) === "self" ? "self" : "planning";
}
