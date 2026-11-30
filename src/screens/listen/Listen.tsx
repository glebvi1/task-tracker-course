import {
  type DragEvent,
  type JSX,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { useHub } from "#src/listen/hub.ts";
import { notify, sync } from "#src/listen/sync.ts";
import { startUploads } from "#src/listen/uploader.ts";
import { Button } from "#src/ui/Button.tsx";
import { Chip } from "#src/ui/Chip.tsx";
import { PageHead } from "#src/ui/PageHead.tsx";
import { Loading } from "#src/ui/State.tsx";
import { IconCloudOff, IconPlus, IconSearch } from "#src/ui/icon.tsx";
import { useNarrow } from "#src/ui/pointer.ts";

import { AddSheet } from "./AddSheet.tsx";
import { Episode } from "./Episode.tsx";
import { Library } from "./Library.tsx";
import styles from "./Listen.module.scss";
import { TakeawayFeed } from "./TakeawayFeed.tsx";
import { TakeawaySheetHost } from "./TakeawaySheet.tsx";
import { useEpisodeViews, useOnline } from "./data.ts";
import { rememberListenPath, rememberScroll, scrollFor } from "./memory.ts";

// Раздел «Слушать»: библиотека, лента выводов и экран выпуска. Раздел помнит, где был человек,
// вплоть до прокрутки, а плашка истёкшего входа висит над ним, не заслоняя плеер.
export function Listen({ onLogin }: { onLogin: () => void }): JSX.Element {
  const { pathname } = useLocation();
  const ready = useHub(sync, (s) => s.ready);
  const unauthorized = useHub(sync, (s) => s.unauthorized);
  const narrow = useNarrow();
  const [dragging, setDragging] = useState(false);
  const depthRef = useRef(0);

  useEffect(() => {
    if (pathname !== "/listen/add") {
      rememberListenPath(pathname);
    }
  }, [pathname]);

  // Прокрутка сохраняется по ходу, а не при уходе: к моменту размонтирования раскладка
  // нового экрана уже могла её обрезать.
  useEffect(() => {
    if (!ready) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      window.scrollTo(0, scrollFor(pathname));
    });
    function onScroll(): void {
      rememberScroll(pathname, window.scrollY);
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
    };
  }, [pathname, ready]);

  function hasFiles(e: DragEvent): boolean {
    return !narrow && e.dataTransfer.types.includes("Files");
  }

  if (!ready) {
    return <Loading rows={4} />;
  }

  return (
    <div
      className={styles.root}
      onDragEnter={(e) => {
        if (hasFiles(e)) {
          depthRef.current++;
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (hasFiles(e)) {
          depthRef.current = Math.max(0, depthRef.current - 1);
          if (depthRef.current === 0) {
            setDragging(false);
          }
        }
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) {
          return;
        }
        e.preventDefault();
        depthRef.current = 0;
        setDragging(false);
        void upload([...e.dataTransfer.files]);
      }}
    >
      {unauthorized && (
        <div className={styles.auth} role="status">
          <span className={styles.authText}>
            Войдите, чтобы синхронизировать
          </span>
          <Button variant="secondary" onClick={onLogin}>
            Войти
          </Button>
        </div>
      )}
      <Routes>
        <Route element={<Modes adding={false} mode="library" />} index />
        <Route element={<Modes adding mode="library" />} path="add" />
        <Route
          element={<Modes adding={false} mode="takeaways" />}
          path="takeaways"
        />
        <Route element={<Episode />} path=":id" />
      </Routes>
      <TakeawaySheetHost />
      {dragging && (
        <div className={styles.drop}>
          <div className={styles.dropPanel}>
            Отпустите — каждый файл станет выпуском
          </div>
        </div>
      )}
    </div>
  );
}

function Modes({
  mode,
  adding,
}: {
  mode: "library" | "takeaways";
  adding: boolean;
}): JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();
  const online = useOnline();
  const views = useEpisodeViews();
  const [queries, setQueries] = useState({ library: "", takeaways: "" });
  const query = queries[mode];
  const count = useMemo(
    () => views.filter((v) => !v.episode.removed).length,
    [views],
  );

  function setQuery(next: string): void {
    setQueries((q) => ({ ...q, [mode]: next }));
  }

  function openAdd(): void {
    void navigate("/listen/add");
  }

  function closeAdd(): void {
    if (location.key === "default") {
      void navigate("/listen", { replace: true });
      return;
    }
    void navigate(-1);
  }

  const search = (
    <label className={styles.search}>
      <span className={styles.searchIcon}>
        <IconSearch />
      </span>
      <input
        className={styles.searchField}
        aria-label={
          mode === "library" ? "Поиск по выпускам" : "Поиск по выводам"
        }
        enterKeyHint="search"
        placeholder={
          mode === "library" ? "Название или автор" : "Текст вывода или выпуск"
        }
        type="search"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
        }}
      />
    </label>
  );

  return (
    <>
      <div className={styles.head}>
        <PageHead
          actions={
            mode === "library" ? (
              <Button variant="secondary" onClick={openAdd}>
                <IconPlus />
                Добавить
              </Button>
            ) : undefined
          }
          hint={episodesLabel(count)}
          title="Слушать"
        />
      </div>

      <div className={styles.bar}>
        <div className={styles.modes} role="tablist">
          <button
            className={
              mode === "library" ? `${styles.mode} ${styles._on}` : styles.mode
            }
            aria-selected={mode === "library"}
            role="tab"
            type="button"
            onClick={() => {
              void navigate("/listen", { replace: true });
            }}
          >
            Библиотека
          </button>
          <button
            className={
              mode === "takeaways"
                ? `${styles.mode} ${styles._on}`
                : styles.mode
            }
            aria-selected={mode === "takeaways"}
            role="tab"
            type="button"
            onClick={() => {
              void navigate("/listen/takeaways", { replace: true });
            }}
          >
            Выводы
          </button>
        </div>
        {!online && (
          <span className={styles.offline}>
            <Chip icon={<IconCloudOff />} tone="off">
              Без сети
            </Chip>
          </span>
        )}
        {mode === "library" && (
          <Button
            className={styles.barAdd}
            variant="secondary"
            onClick={openAdd}
          >
            <IconPlus />
            Добавить
          </Button>
        )}
        <div className={styles.barSearch}>{search}</div>
      </div>
      <div className={styles.searchRow}>{search}</div>

      {mode === "library" ? (
        <Library query={query} />
      ) : (
        <TakeawayFeed query={query} />
      )}

      {adding && <AddSheet onClose={closeAdd} />}
    </>
  );
}

async function upload(files: readonly File[]): Promise<void> {
  if (files.length === 0) {
    return;
  }
  const rejected = await startUploads(files);
  for (const r of rejected) {
    notify(`${r.fileName}: ${r.text}`);
  }
}

function episodesLabel(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? "выпуск"
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? "выпуска"
        : "выпусков";
  return `${String(n)} ${word}`;
}

export const onlyForTesting = { episodesLabel };
