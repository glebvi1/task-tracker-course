import { type JSX, type MouseEvent, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { clock, spanLabel } from "#src/domain/listen.ts";
import { useHub } from "#src/listen/hub.ts";
import { player } from "#src/listen/player.ts";
import type { EpisodeView } from "#src/listen/views.ts";
import { Chip } from "#src/ui/Chip.tsx";
import {
  IconCloudOff,
  IconDownload,
  IconDownloaded,
  IconNote,
  IconRetry,
} from "#src/ui/icon.tsx";

import { Cover } from "./Cover.tsx";
import { useEpisodeActions } from "./EpisodeActions.tsx";
import styles from "./EpisodeRow.module.scss";
import { Menu } from "./Menu.tsx";
import { episodePath } from "./data.ts";
import { statusLabel } from "./labels.ts";

/** Долгое нажатие на телефоне открывает то же меню, что «⋯». */
const LONG_PRESS_MS = 500;
const PRESS_SLOP_PX = 10;

// Строка выпуска в библиотеке — строка, а не карточка: так список из сотни подкастов остаётся
// спокойным. Вся строка ведёт в плеер растянутой ссылкой, а меню лежит поверх неё: вкладывать
// кнопку в ссылку нельзя.
export function EpisodeRow({
  view,
  online,
}: {
  view: EpisodeView;
  online: boolean;
}): JSX.Element {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const actions = useEpisodeActions(view, online);
  const playing = useHub(player, (s) => s.playing && s.episodeId === view.id);
  const pressRef = useRef<{
    timer: number;
    fired: boolean;
    x: number;
    y: number;
  } | null>(null);
  const { episode } = view;
  const status = statusLabel(view);
  const started =
    !view.listened && view.positionSec > 0 && episode.durationSec !== null;
  const unavailable = !online && view.playable && view.savedCount === 0;

  function pressStart(x: number, y: number): void {
    pressEnd();
    const press = {
      fired: false,
      x,
      y,
      timer: window.setTimeout(() => {
        press.fired = true;
        setMenu(true);
      }, LONG_PRESS_MS),
    };
    pressRef.current = press;
  }

  // Палец на стекле никогда не стоит неподвижно: долгое нажатие срывает только настоящий сдвиг —
  // прокрутка списка, а не дрожь в пару пикселей.
  function pressMove(x: number, y: number): void {
    const press = pressRef.current;
    if (
      press !== null &&
      Math.hypot(x - press.x, y - press.y) > PRESS_SLOP_PX
    ) {
      pressEnd();
    }
  }

  function pressEnd(): void {
    if (pressRef.current !== null) {
      window.clearTimeout(pressRef.current.timer);
    }
  }

  const cls = [
    styles.root,
    unavailable ? styles._unavailable : "",
    view.listened ? styles._listened : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li
      className={cls}
      onContextMenu={(e) => {
        if (pressRef.current?.fired === true) {
          e.preventDefault();
        }
      }}
      onPointerCancel={pressEnd}
      onPointerDown={(e) => {
        if (e.pointerType === "touch") {
          pressStart(e.clientX, e.clientY);
        }
      }}
      onPointerMove={(e) => {
        pressMove(e.clientX, e.clientY);
      }}
      onPointerUp={pressEnd}
    >
      <Cover className={styles.cover} episode={episode} />
      <div className={styles.main}>
        <Link
          className={styles.title}
          draggable={false}
          to={episodePath(view.id)}
          onClick={(e: MouseEvent<HTMLAnchorElement>) => {
            if (pressRef.current?.fired === true) {
              e.preventDefault();
              pressRef.current = null;
            }
          }}
        >
          {episode.title}
        </Link>
        <div className={styles.meta}>
          {playing && (
            <span className={styles.bars} aria-hidden>
              <span />
              <span />
              <span />
            </span>
          )}
          {episode.author !== "" && (
            <span className={styles.author}>{episode.author}</span>
          )}
          {status === null ? (
            episode.durationSec !== null && (
              <span className={styles.length}>
                {episode.author === "" ? "" : "· "}
                {spanLabel(episode.durationSec)}
              </span>
            )
          ) : (
            <Chip
              icon={status.offline ? <IconCloudOff /> : undefined}
              mono={status.mono}
              tone={status.tone}
            >
              {status.text}
            </Chip>
          )}
          <span className={styles.badges}>
            {view.takeawayCount > 0 && (
              <span className={styles.count} title="Выводы">
                <IconNote />
                {view.takeawayCount}
              </span>
            )}
            <DeviceMark view={view} online={online} />
          </span>
        </div>
        {started && episode.durationSec !== null && (
          <div className={styles.progress}>
            <span className={styles.meter}>
              <span
                className={styles.fill}
                style={{
                  width: `${String(Math.min(100, (view.positionSec / episode.durationSec) * 100))}%`,
                }}
              />
            </span>
            <span className={styles.left}>
              осталось {spanLabel(episode.durationSec - view.positionSec)}
            </span>
          </div>
        )}
        {view.status === "uploading" && (
          <div className={styles.note}>
            Не закрывайте приложение до конца загрузки
          </div>
        )}
        {(view.status === "upload-interrupted" ||
          view.status === "upload-need-file") && (
          <div className={styles.actionsLine}>
            <button
              className={styles.inline}
              type="button"
              onClick={actions.resumeUpload}
            >
              Продолжить
            </button>
          </div>
        )}
        {(view.status === "error" ||
          view.status === "rejected" ||
          view.status === "upload-failed") && (
          <div className={styles.errorLine}>
            {view.error !== null && (
              <span className={styles.error}>{view.error}</span>
            )}
            <span className={styles.actionsLine}>
              {episode.duplicateOf !== null ? (
                <button
                  className={styles.inline}
                  type="button"
                  onClick={() => {
                    if (episode.duplicateOf !== null) {
                      void navigate(episodePath(episode.duplicateOf));
                    }
                  }}
                >
                  Открыть
                </button>
              ) : (
                <button
                  className={styles.inline}
                  type="button"
                  onClick={actions.retry}
                >
                  <IconRetry />
                  Повторить
                </button>
              )}
              <button
                className={styles.inline}
                type="button"
                onClick={actions.remove}
              >
                Удалить
              </button>
            </span>
          </div>
        )}
      </div>
      <Menu
        className={styles.menu}
        items={actions.items}
        label={`Меню выпуска «${episode.title}»`}
        open={menu}
        onOpenChange={setMenu}
      />
      {actions.dialogs}
    </li>
  );
}

function DeviceMark({
  view,
  online,
}: {
  view: EpisodeView;
  online: boolean;
}): JSX.Element | null {
  if (!view.playable) {
    return null;
  }
  if (view.saved) {
    return view.downloadWanted ? (
      <span className={styles.device} title="Скачано">
        <IconDownloaded />
      </span>
    ) : null;
  }
  if (view.downloadWanted) {
    return online ? (
      <span className={styles.device} title="Скачивается">
        <IconDownload />
        {Math.floor((view.savedCount / Math.max(1, view.chunkTotal)) * 100)} %
      </span>
    ) : (
      <span className={`${styles.device} ${styles._waiting}`} title="Ждёт сети">
        <IconCloudOff />
      </span>
    );
  }
  if (!online && view.savedCount > 0) {
    return (
      <span className={styles.offlineRun}>
        без сети —{" "}
        {view.offlineSec >= 60
          ? spanLabel(view.offlineSec)
          : clock(view.offlineSec)}
      </span>
    );
  }
  return null;
}
