import { type ChangeEvent, type JSX, useEffect, useRef, useState } from "react";

import * as api from "#src/api/client.ts";
import type { OwnerContext } from "#src/domain/model.ts";
import { dayLabel, weekLabel } from "#src/domain/time.ts";
import { usePlanning, weekPicked } from "#src/store/planning.tsx";
import { useSnapshot, useStore } from "#src/store/store.tsx";
import { Button } from "#src/ui/Button.tsx";
import { Checkbox } from "#src/ui/Checkbox.tsx";
import { Chip } from "#src/ui/Chip.tsx";
import { Section } from "#src/ui/Section.tsx";
import { typing } from "#src/ui/dismiss.ts";
import {
  IconChevronDown,
  IconClose,
  IconMentor,
  IconPlan,
  IconProjects,
  IconTrash,
} from "#src/ui/icon.tsx";

import { PlanTally } from "./PlanTally.tsx";
import styles from "./Settings.module.scss";
import { textFiles, wordsLabel } from "./material.ts";

// Настройки — модальный эпизод, а не четвёртый раздел приложения: открыл, поправил, закрыл.
// Поэтому окно, а не маршрут: возвращаться сюда кнопкой «назад» незачем, а `/settings`
// в истории мешал бы ходить по проектам.
//
// Внутри три вещи, у которых общего только одно — все они редкие. Планирование включается
// раз в неделю, контекст про себя правится раз в месяц, промпты читаются, когда разбор
// ментора вдруг оказался странным. Каждая из них торчала бы на виду впустую.

type Tab = "planning" | "self" | "prompts";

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
    title: "Контекст про тебя",
    icon: <IconProjects />,
  },
  {
    id: "prompts",
    name: "Промпты",
    title: "Обращения к модели",
    icon: <IconMentor />,
  },
];

export function SettingsLegacy({
  onClose,
}: {
  onClose: () => void;
}): JSX.Element {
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
          <span className={styles.navTitle}>Настройки</span>
          {TABS.map((item) => (
            <button
              key={item.id}
              className={
                item.id === tab
                  ? `${styles.navLink} ${styles._on}`
                  : styles.navLink
              }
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
            <span className={styles.headTitle}>{current.title}</span>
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
            {tab === "prompts" && <PromptsTab />}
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
        Режим выбора задач: рядом с каждой появляется круглый маркер, галочка на
        группе выбирает её задачи.
      </p>

      {planning.goal === null ? (
        <>
          <div className={styles.planRow}>
            <Button
              onClick={() => {
                start("week");
              }}
            >
              Планировать неделю
            </Button>
            <Button
              onClick={() => {
                start("day");
              }}
            >
              Планировать день
            </Button>
          </div>
          {/* Состав недели назван до входа в режим: он объясняет галочки, которые человек
              увидит через секунду, — они не чужой выбор, а то, что в неделе уже лежит. */}
          <p className={styles.planNote}>
            неделя {weekLabel(today)} · в ней {inWeek} · завтра{" "}
            {dayLabel(tomorrow)}
          </p>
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
          Это уходит в КАЖДЫЙ промпт — и в разбор голосовухи, и в любой отчёт.
          Кто ты, чем занят, что для тебя важно, как называешь свои проекты.
        </p>
        <textarea
          className={styles.area}
          placeholder="Меня зовут… Я занимаюсь… «БГ» и «Гироскоп» — это один и тот же проект…"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
        />
        <div className={styles.meta}>
          <span className={styles.chars}>
            в каждый промпт уходит {wordsLabel(chars)}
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
  const { setOwnerFileEnabled, deleteOwnerFile } = useStore();
  return (
    <div
      className={item.enabled ? styles.file : `${styles.file} ${styles._off}`}
    >
      {/* Выключить дешевле, чем удалить: лишнее убирают из промпта, не теряя материал. */}
      <Checkbox
        checked={item.enabled}
        title={
          item.enabled ? "Не учитывать в промптах" : "Учитывать в промптах"
        }
        onToggle={() => {
          void setOwnerFileEnabled(item.id, !item.enabled);
        }}
      />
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

// ─── Промпты ───────────────────────────────────────────────────────────────────

function PromptsTab(): JSX.Element {
  const [catalog, setCatalog] = useState<api.PromptCatalog | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  // Справочник не входит в снапшот: он нужен ровно тем, кто открыл эту вкладку, и меняется
  // только отсюда же — правка возвращает его целиком, потому что задевает и примеры запросов.
  useEffect(() => {
    void api
      .prompts()
      .then(setCatalog)
      .catch(() => {
        setFailed(true);
      });
  }, []);

  if (failed) {
    return <p className={styles.blank}>справочник не загрузился</p>;
  }
  if (catalog === null) {
    return <p className={styles.blank}>читаю промпты</p>;
  }

  return (
    <>
      <p className={styles.lead}>
        Всё, что трекер отправляет модели. Инструкции правятся прямо здесь и
        уходят в следующий же запрос. Всё остальное — счёт, списки задач,
        календарь, каталог проектов — собирает код из базы и показано как есть.
      </p>
      <div className={styles.table}>
        {catalog.common.map((row) => (
          <ContextCells key={row.block} row={row} />
        ))}
      </div>

      <div className={styles.appendixTitle}>Сценарии</div>
      <div className={styles.scenarios}>
        {catalog.scenarios.map((s) => (
          <Scenario
            key={s.id}
            open={open === s.id}
            scenario={s}
            onSaved={setCatalog}
            onToggle={() => {
              // Раскрыт всегда ровно один: шесть развёрнутых промптов — километр текста,
              // в котором теряется и тот, ради которого сюда пришли.
              setOpen(open === s.id ? null : s.id);
            }}
          />
        ))}
      </div>
    </>
  );
}

/** Две ячейки строки таблицы контекста: ключ и источник. */
function ContextCells({ row }: { row: api.ContextRow }): JSX.Element {
  return (
    <>
      <span className={styles.cellBlock}>{row.block}</span>
      <span className={styles.cellFrom}>{row.from}</span>
    </>
  );
}

function Scenario({
  scenario,
  open,
  onToggle,
  onSaved,
}: {
  scenario: api.PromptScenario;
  open: boolean;
  onToggle: () => void;
  onSaved: (catalog: api.PromptCatalog) => void;
}): JSX.Element {
  const edited = scenario.blocks.some((block) => block.edited === true);
  return (
    <div
      className={open ? `${styles.scenario} ${styles._open}` : styles.scenario}
    >
      <button
        className={styles.scenarioHead}
        aria-expanded={open}
        type="button"
        onClick={onToggle}
      >
        <span className={styles.caret}>
          <IconChevronDown />
        </span>
        <span className={styles.scenarioName}>{scenario.name}</span>
        <span className={styles.tags}>
          {edited && <Chip>правлено</Chip>}
          <Chip tone="off">{scenario.transport}</Chip>
        </span>
      </button>

      {open && (
        <div className={styles.scenarioBody}>
          <p className={styles.when}>Когда: {scenario.when}</p>
          <p className={styles.entry}>{scenario.entry}</p>
          <span className={styles.tags}>
            {scenario.settings.map((tag) => (
              <Chip key={tag} tone="off">
                {tag}
              </Chip>
            ))}
          </span>

          <div className={styles.table}>
            <span className={styles.tableHead}>блок контекста</span>
            <span className={styles.tableHead}>откуда</span>
            {scenario.context.map((row) => (
              <ContextCells key={row.block} row={row} />
            ))}
          </div>

          {scenario.blocks.map((block) =>
            block.key === undefined ? (
              <Block key={block.title} text={block.text} title={block.title} />
            ) : (
              <Editable key={block.title} block={block} onSaved={onSaved} />
            ),
          )}
          <p className={styles.aside}>{scenario.note}</p>
        </div>
      )}
    </div>
  );
}

/**
 * Редактируемая инструкция. Это админка: текст правится прямо здесь и уходит в следующий же
 * запрос к модели.
 *
 * Сохранение по кнопке, а не по таймеру, — в отличие от заметки про себя. Разница по смыслу:
 * заметку человек дописывает про себя, и потерять её было бы обиднее, чем сохранить лишний
 * раз; промпт — это инструкция модели, и полусохранённая правка посреди фразы означала бы
 * разбор по кривому промпту. Поэтому здесь виден и момент отправки, и путь назад.
 */
function Editable({
  block,
  onSaved,
}: {
  block: api.PromptBlock;
  onSaved: (catalog: api.PromptCatalog) => void;
}): JSX.Element {
  const { key } = block;
  // Поле пересоздаётся вместе с текстом блока: `key={block.text}` на компоненте сбрасывал бы
  // и фокус, поэтому состояние сравнивается с пришедшим значением прямо в рендере — так
  // React и предлагает синхронизировать состояние с пропсом, без эффекта и лишнего кадра.
  const [saved, setSaved] = useState(block.text);
  const [text, setText] = useState(block.text);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  if (saved !== block.text) {
    setSaved(block.text);
    setText(block.text);
  }

  const dirty = text.trim() !== block.text.trim();

  function run(action: () => Promise<api.PromptCatalog>): void {
    setBusy(true);
    setFailure("");
    void (async () => {
      try {
        onSaved(await action());
      } catch {
        // Плашка стора сюда не дотягивается: справочник живёт мимо снапшота. Поэтому свой
        // текст об отказе прямо у поля — молча оставить непринятую правку нельзя.
        setFailure("не сохранилось — попробуй ещё раз");
      } finally {
        setBusy(false);
      }
    })();
  }

  return (
    <div className={styles.block}>
      <div className={styles.blockHead}>
        <span className={styles.blockTitle}>{block.title}</span>
        {block.edited === true && <Chip tone="off">правлено</Chip>}
      </div>
      {block.about !== undefined && (
        <p className={styles.blockAbout}>{block.about}</p>
      )}
      <textarea
        className={styles.editor}
        disabled={busy}
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
        }}
      />
      <div className={styles.blockFoot}>
        {failure !== "" && <span className={styles.failure}>{failure}</span>}
        {block.edited === true && (
          <Button
            disabled={busy}
            variant="ghost"
            onClick={() => {
              if (key !== undefined) {
                run(() => api.resetPrompt(key));
              }
            }}
          >
            Вернуть исходный
          </Button>
        )}
        <Button
          disabled={!dirty || busy}
          variant="primary"
          onClick={() => {
            if (key !== undefined) {
              run(() => api.savePrompt(key, text));
            }
          }}
        >
          {busy ? "Сохраняю" : "Сохранить"}
        </Button>
      </div>
    </div>
  );
}

function Block({ title, text }: { title: string; text: string }): JSX.Element {
  const [all, setAll] = useState(false);
  // Обрез честный, по строкам: маска-градиент в этой системе запрещена, а «читать целиком»
  // на коротком тексте была бы кнопкой ни за чем.
  const long = text.split("\n").length > 12;

  return (
    <div className={styles.block}>
      <div className={styles.blockHead}>
        <span className={styles.blockTitle}>{title}</span>
      </div>
      <pre className={all ? `${styles.pre} ${styles._all}` : styles.pre}>
        {text}
      </pre>
      {long && (
        <Button
          className={styles.more}
          variant="ghost"
          onClick={() => {
            setAll(!all);
          }}
        >
          {all ? "свернуть" : "читать целиком"}
        </Button>
      )}
    </div>
  );
}

function storedTab(): Tab {
  const saved = window.localStorage.getItem(TAB_KEY);
  // Ищем сам пункт, а не приводим строку к типу: в хранилище может лежать что угодно, и
  // найденный пункт — это доказательство, а не обещание.
  return TABS.find((t) => t.id === saved)?.id ?? "planning";
}
