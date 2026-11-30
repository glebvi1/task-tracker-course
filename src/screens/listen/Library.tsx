import { type JSX, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { bytesLabel, clock } from "#src/domain/listen.ts";
import { chunks, deviceBytes } from "#src/listen/chunks.ts";
import { removeAllFromDevice } from "#src/listen/downloader.ts";
import { useHub } from "#src/listen/hub.ts";
import { player, toggle } from "#src/listen/player.ts";
import {
  continued,
  FILTERS,
  type LibraryFilter,
  SERVER_WARN_BYTES,
  shelf,
} from "#src/listen/rules.ts";
import { sync } from "#src/listen/sync.ts";
import type { EpisodeView } from "#src/listen/views.ts";
import { Button } from "#src/ui/Button.tsx";
import { Empty } from "#src/ui/State.tsx";
import { IconClose, IconPause, IconPlay, IconPlus } from "#src/ui/icon.tsx";

import { Confirm } from "./Confirm.tsx";
import { Cover } from "./Cover.tsx";
import { EpisodeRow } from "./EpisodeRow.tsx";
import styles from "./Library.module.scss";
import { Menu } from "./Menu.tsx";
import { episodePath, useEpisodeViews, useOnline } from "./data.ts";

const FILTER_KEY = "tracker.listen.filter";

const CLEAR_TEXT =
  "Скачанное и временные копии удалятся с этого устройства. Выводы, черновики и нерасшифрованные записи останутся.";

// Библиотека: «Продолжить», фильтры, список и строка хранилища. Поиск рисует общий лейаут
// раздела, сюда приходит только запрос.
export function Library({ query }: { query: string }): JSX.Element {
  const navigate = useNavigate();
  const views = useEpisodeViews();
  const online = useOnline();
  const [filter, setFilter] = useState<LibraryFilter>(storedFilter);
  const live = useMemo(() => views.filter((v) => !v.episode.removed), [views]);
  const list = useMemo(() => shelf(live, filter, query), [live, filter, query]);
  const next = useMemo(() => continued(live), [live]);

  function choose(id: LibraryFilter): void {
    setFilter(id);
    try {
      window.localStorage.setItem(FILTER_KEY, id);
    } catch {
      // Не запомнили — в следующий раз откроется фильтр по умолчанию.
    }
  }

  if (live.length === 0) {
    return (
      <div className={styles.blank}>
        <Empty
          action={
            <Button
              variant="primary"
              onClick={() => {
                void navigate("/listen/add");
              }}
            >
              <IconPlus />
              Добавить первый выпуск
            </Button>
          }
          hint="Добавьте ссылку на видео или подкаст — звук извлечётся сам и будет играть без сети."
          title="Библиотека пуста"
        />
        <Storage views={views} online={online} />
      </div>
    );
  }

  return (
    <div className={styles.root}>
      {next !== null && query.trim() === "" && <Continue view={next} />}

      <div className={styles.filters} aria-label="Фильтры" role="toolbar">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            className={
              f.id === filter ? `${styles.filter} ${styles._on}` : styles.filter
            }
            aria-pressed={f.id === filter}
            type="button"
            onClick={() => {
              choose(f.id);
            }}
          >
            {f.label}
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <div className={styles.empty}>
          {query.trim() === "" ? (
            <Empty hint={emptyHint(filter)} title="Здесь пусто" />
          ) : (
            <Empty title="Ничего не нашлось" />
          )}
        </div>
      ) : (
        <ol className={styles.list}>
          {list.map((view) => (
            <EpisodeRow key={view.id} view={view} online={online} />
          ))}
        </ol>
      )}

      <Storage views={views} online={online} />
    </div>
  );
}

function Continue({ view }: { view: EpisodeView }): JSX.Element {
  const loaded = useHub(player, (s) => s.episodeId === view.id);
  const playing = useHub(player, (s) => s.playing && s.episodeId === view.id);
  const livePosition = useHub(player, (s) => Math.floor(s.positionSec));
  const { episode } = view;
  const duration = episode.durationSec ?? 0;
  const position = loaded ? livePosition : view.positionSec;
  const share = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;

  return (
    <section className={styles.continue}>
      <Cover className={styles.continueCover} episode={episode} />
      <div className={styles.continueMain}>
        <div className={styles.continueHead}>Продолжить</div>
        <Link className={styles.continueTitle} to={episodePath(view.id)}>
          {episode.title}
        </Link>
        {episode.author !== "" && (
          <div className={styles.continueAuthor}>{episode.author}</div>
        )}
      </div>
      <div className={styles.continueProgress}>
        <span className={styles.continueMeter}>
          <span
            className={styles.continueFill}
            style={{ width: `${String(share)}%` }}
          />
        </span>
        <span className={styles.continueTime}>
          {clock(position)} из {clock(duration)}
        </span>
      </div>
      <button
        className={styles.continuePlay}
        aria-label={playing ? "Пауза" : "Играть"}
        type="button"
        onClick={() => {
          toggle(view.id);
        }}
      >
        {playing ? <IconPause /> : <IconPlay />}
      </button>
    </section>
  );
}

function Storage({
  views,
  online,
}: {
  views: readonly EpisodeView[];
  online: boolean;
}): JSX.Element {
  const library = useHub(sync, (s) => s.library);
  const index = useHub(chunks, (s) => s);
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const onDevice = deviceBytes(
    index,
    views.map((v) => v.episode),
  );
  const server = library?.serverBytes ?? 0;
  const heavy = server > SERVER_WARN_BYTES;

  return (
    <footer className={styles.storage}>
      <div className={styles.storageLine}>
        <span className={heavy ? styles._warn : undefined}>
          На сервере: {library === null ? "—" : bytesLabel(server)}
        </span>
        <span> · На этом устройстве: {bytesLabel(onDevice)}</span>
        <Menu
          className={styles.storageMenu}
          items={[
            {
              key: "clear",
              label: "Убрать с устройства всё скачанное",
              icon: <IconClose />,
              disabled: onDevice === 0,
              onSelect: () => {
                setConfirm(true);
              },
            },
          ]}
          label="Хранилище на устройстве"
          open={menu}
          onOpenChange={setMenu}
        />
      </div>
      {heavy && (
        <div className={styles.storageWarn}>
          Аудио занимает {bytesLabel(server)} — удалите старое
        </div>
      )}
      {library?.diskLow === true && (
        <div className={styles.storageWarn}>
          На сервере кончается место — новые выпуски не принимаются
        </div>
      )}
      {!online && (
        <div className={styles.storageNote}>
          Нет сети — показано последнее известное
        </div>
      )}
      {confirm && (
        <Confirm
          confirmLabel="Убрать"
          danger
          text={CLEAR_TEXT}
          title="Убрать всё скачанное?"
          onCancel={() => {
            setConfirm(false);
          }}
          onConfirm={() => {
            setConfirm(false);
            void removeAllFromDevice();
          }}
        />
      )}
    </footer>
  );
}

function emptyHint(filter: LibraryFilter): string {
  switch (filter) {
    case "saved": {
      return "Скачанных выпусков нет — «Скачать» есть в меню выпуска.";
    }
    case "listening": {
      return "Начатых выпусков нет.";
    }
    case "fresh": {
      return "Все выпуски уже начаты.";
    }
    case "listened": {
      return "Дослушанных выпусков пока нет.";
    }
    case "unfinished": {
      return "Всё дослушано.";
    }
    case "all": {
      return "";
    }
  }
}

function storedFilter(): LibraryFilter {
  try {
    const stored = window.localStorage.getItem(FILTER_KEY);
    return FILTERS.find((f) => f.id === stored)?.id ?? "unfinished";
  } catch {
    return "unfinished";
  }
}
