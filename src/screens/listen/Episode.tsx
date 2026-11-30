import { type JSX, type ReactNode, useEffect, useRef, useState } from "react";
import {
  Navigate,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";

import { clock, SPEEDS } from "#src/domain/listen.ts";
import { chunks, clearNoSpace, savedFor } from "#src/listen/chunks.ts";
import {
  downloads,
  removeFromDevice,
  cancelDownload,
  startDownload,
} from "#src/listen/downloader.ts";
import { entryOf, useHub } from "#src/listen/hub.ts";
import {
  acceptRemote,
  changeSpeed,
  player,
  seek,
  skip,
  toggle,
} from "#src/listen/player.ts";
import { savedSpans, SKIP_SEC } from "#src/listen/rules.ts";
import { effectiveSpeed, sync } from "#src/listen/sync.ts";
import { Button } from "#src/ui/Button.tsx";
import { Chip } from "#src/ui/Chip.tsx";
import { Empty, Loading } from "#src/ui/State.tsx";
import { typing } from "#src/ui/dismiss.ts";
import {
  IconBack15,
  IconClose,
  IconCloudOff,
  IconDownload,
  IconDownloaded,
  IconExternal,
  IconForward15,
  IconHeadphones,
  IconPause,
  IconPlay,
  IconPlus,
  IconRetry,
} from "#src/ui/icon.tsx";
import { useNarrow } from "#src/ui/pointer.ts";

import { Confirm } from "./Confirm.tsx";
import { Cover } from "./Cover.tsx";
import styles from "./Episode.module.scss";
import { useEpisodeActions } from "./EpisodeActions.tsx";
import { EpisodeTakeaways } from "./EpisodeTakeaways.tsx";
import { Menu } from "./Menu.tsx";
import { Scrubber } from "./Scrubber.tsx";
import { openTakeawaySheet } from "./TakeawaySheet.tsx";
import { episodePath, useEpisodeView, useOnline } from "./data.ts";
import { statusLabel } from "./labels.ts";

// Экран выпуска: плеер и выводы по нему. На телефоне первый экран — «сцена» плеера с
// управлением под большим пальцем, выводы — ниже прокруткой. Пока выпуск не обработан или
// аудио удалено, вместо плеера — его статус, а выводы писать можно всё равно.
export function Episode(): JSX.Element {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const narrow = useNarrow();
  const online = useOnline();
  const view = useEpisodeView(id);
  const remapped = useHub(sync, (s) => entryOf(s.remaps, id));
  const libraryLoaded = useHub(sync, (s) => s.library !== null);
  const speed = useHub(sync, effectiveSpeed);
  const state = useHub(player, (s) => s);
  const index = useHub(chunks, (s) => s);
  const background = useHub(downloads, (s) => entryOf(s.background, id));
  const actions = useEpisodeActions(view, online);
  const [menu, setMenu] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [unsave, setUnsave] = useState(false);
  const insertedRef = useRef(false);

  // Экран открыт напрямую (ярлык, ссылка, уведомление) — «назад» должно вести в библиотеку,
  // а не закрывать приложение: подкладываем её в историю под экран выпуска.
  useEffect(() => {
    if (insertedRef.current || location.key !== "default") {
      return;
    }
    insertedRef.current = true;
    void navigate("/listen", { replace: true });
    void navigate(location.pathname);
  }, [location.key, location.pathname, navigate]);

  // Клавиши на компьютере: пробел — ▶/⏸, стрелки — ±15 секунд. Не из поля и не поверх шторки.
  useEffect(() => {
    if (narrow || view === null || !view.playable) {
      return;
    }
    function onKey(e: KeyboardEvent): void {
      if (
        e.defaultPrevented ||
        typing(e.target) ||
        document.querySelector("[aria-modal]") !== null
      ) {
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        toggle(id);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        skip(id, -SKIP_SEC);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        skip(id, SKIP_SEC);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [narrow, view, id]);

  // Переадресация — только для ссылки, которая оказалась дублем ещё при отправке: такого выпуска
  // на сервере нет вовсе. Дубль, узнанный при разборе, в библиотеке есть и показывает свой статус
  // «Уже в библиотеке» с переходом к оригиналу.
  if (remapped !== undefined && view === null) {
    return <Navigate replace to={episodePath(remapped)} />;
  }

  const fromFeed = isFromFeed(location.state);
  const crumb = (
    <button
      className={styles.crumb}
      type="button"
      onClick={() => {
        if (window.history.length > 1 && location.key !== "default") {
          void navigate(-1);
        } else {
          void navigate(fromFeed ? "/listen/takeaways" : "/listen");
        }
      }}
    >
      ← {fromFeed ? "Выводы" : "Библиотека"}
    </button>
  );

  if (view === null) {
    return libraryLoaded ? (
      <div className={styles.root}>
        {crumb}
        <Empty
          hint="Возможно, его удалили на другом устройстве."
          title="Выпуск не найден"
        />
      </div>
    ) : (
      <Loading rows={4} />
    );
  }

  const { episode } = view;
  const loaded = state.episodeId === id;
  const duration =
    loaded && state.durationSec > 0
      ? state.durationSec
      : (episode.durationSec ?? 0);
  const position = loaded
    ? state.positionSec
    : view.listened
      ? duration
      : view.positionSec;
  const playing = loaded && state.playing;
  const have =
    episode.audio === null
      ? new Set<number>()
      : savedFor(index, id, episode.audio.rev);
  const spans =
    episode.audio === null ? [] : savedSpans(episode.audio.chunks, have);
  const noCopy =
    view.playable &&
    have.size === 0 &&
    (!online || (loaded && state.notice === "not-saved"));

  const lowSpace = index.noSpace && view.downloadWanted && !view.saved;
  const banner = bannerFor();
  const status = statusLabel(view);

  function bannerFor(): ReactNode {
    if (noCopy) {
      return (
        <div className={`${styles.banner} ${styles._warn}`}>
          <IconCloudOff />
          <span>Нет сети — этот выпуск не скачан</span>
        </div>
      );
    }
    if (loaded && state.notice === "gap") {
      return (
        <div className={`${styles.banner} ${styles._warn}`}>
          <IconCloudOff />
          <span>Дальше не скачано — продолжится, когда появится сеть</span>
        </div>
      );
    }
    if (lowSpace) {
      return (
        <div className={`${styles.banner} ${styles._warn}`}>
          <span>На устройстве не хватает места</span>
        </div>
      );
    }
    if (loaded && state.notice === "other-device") {
      return (
        <div className={styles.banner}>
          <IconHeadphones />
          <span>Играет на другом устройстве</span>
        </div>
      );
    }
    if (loaded && state.remoteAhead !== null) {
      return (
        <div className={styles.banner}>
          <span className={styles.bannerText}>
            На другом устройстве дослушали до {clock(state.remoteAhead)}
          </span>
          <button
            className={styles.bannerAction}
            type="button"
            onClick={acceptRemote}
          >
            Перейти
          </button>
        </div>
      );
    }
    return null;
  }

  const takeaway = (
    <Button
      className={styles.takeaway}
      variant="secondary"
      onClick={() => {
        openTakeawaySheet(navigate, location, {
          episodeId: id,
          takeawayId: null,
        });
      }}
    >
      <IconPlus />
      Вывод
    </Button>
  );

  const download = downloadButton(view);

  function downloadButton(
    item: NonNullable<ReturnType<typeof useEpisodeView>>,
  ): ReactNode {
    const view = item;
    if (!view.playable) {
      return null;
    }
    if (view.saved && view.downloadWanted) {
      return (
        <button
          className={styles.tool}
          type="button"
          onClick={() => {
            setUnsave(true);
          }}
        >
          <IconDownloaded />
          Скачано
        </button>
      );
    }
    if (index.noSpace && view.downloadWanted) {
      return (
        <button
          className={`${styles.tool} ${styles._warn}`}
          type="button"
          onClick={() => {
            clearNoSpace();
            void startDownload(episode);
          }}
        >
          <IconDownload />
          Нет места
        </button>
      );
    }
    if (view.downloadWanted) {
      const share = Math.max(
        view.savedCount / Math.max(1, view.chunkTotal),
        background ?? 0,
      );
      return online ? (
        <button
          className={styles.tool}
          title="Отменить скачивание"
          type="button"
          onClick={() => {
            void cancelDownload(id);
          }}
        >
          <IconClose />
          <span className={styles.numeric}>{Math.floor(share * 100)} %</span>
        </button>
      ) : (
        <button
          className={`${styles.tool} ${styles._quiet}`}
          title="Отменить скачивание"
          type="button"
          onClick={() => {
            void cancelDownload(id);
          }}
        >
          <IconCloudOff />
          Ждёт сети
        </button>
      );
    }
    return (
      <button
        className={styles.tool}
        type="button"
        onClick={() => {
          void startDownload(episode);
        }}
      >
        <IconDownload />
        Скачать
      </button>
    );
  }

  return (
    <div className={styles.root}>
      {crumb}
      <section className={styles.stage}>
        <div className={styles.coverSlot}>
          <Cover className={styles.cover} episode={episode} />
        </div>
        <div className={styles.side}>
          <div className={styles.titleLine}>
            <h1 className={styles.title}>{episode.title}</h1>
            <Menu
              className={styles.menu}
              items={actions.items}
              label="Меню выпуска"
              open={menu}
              onOpenChange={setMenu}
            />
          </div>
          {episode.author !== "" && (
            <div className={styles.author}>{episode.author}</div>
          )}
          {banner !== null && <div className={styles.bannerSlot}>{banner}</div>}
          <div className={styles.spacer} />

          {episode.removed ? (
            <div className={styles.removed}>
              <div className={styles.banner}>
                <span className={styles.bannerText}>
                  Аудио удалено — выводы остались
                </span>
              </div>
              <div className={styles.removedActions}>
                <Button
                  disabled={!online}
                  variant="secondary"
                  onClick={actions.readd}
                >
                  Добавить заново
                </Button>
                {episode.sourceUrl !== null && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      if (episode.sourceUrl !== null) {
                        window.open(
                          episode.sourceUrl,
                          "_blank",
                          "noopener,noreferrer",
                        );
                      }
                    }}
                  >
                    <IconExternal />
                    Открыть оригинал
                  </Button>
                )}
              </div>
            </div>
          ) : view.playable ? (
            <>
              <Scrubber
                disabled={noCopy}
                duration={duration}
                position={position}
                spans={spans}
                onSeek={(sec) => {
                  seek(id, sec);
                }}
              />
              <div className={styles.controls}>
                <div className={styles.transport}>
                  <button
                    className={styles.skip}
                    aria-label="Назад на 15 секунд"
                    title="−15 с (←)"
                    type="button"
                    onClick={() => {
                      skip(id, -SKIP_SEC);
                    }}
                  >
                    <IconBack15 />
                  </button>
                  <button
                    className={styles.play}
                    aria-label={playing ? "Пауза" : "Играть"}
                    disabled={noCopy}
                    title="Пробел"
                    type="button"
                    onClick={() => {
                      toggle(id);
                    }}
                  >
                    {playing ? <IconPause /> : <IconPlay />}
                  </button>
                  <button
                    className={styles.skip}
                    aria-label="Вперёд на 15 секунд"
                    title="+15 с (→)"
                    type="button"
                    onClick={() => {
                      skip(id, SKIP_SEC);
                    }}
                  >
                    <IconForward15 />
                  </button>
                </div>
                <div className={styles.tools}>
                  <span className={styles.speedWrap}>
                    <button
                      className={
                        speed === 1
                          ? styles.tool
                          : `${styles.tool} ${styles._set}`
                      }
                      aria-expanded={speedOpen}
                      aria-label="Скорость"
                      type="button"
                      onClick={() => {
                        setSpeedOpen((o) => !o);
                      }}
                    >
                      <span className={styles.numeric}>
                        {speedLabel(speed)}
                      </span>
                    </button>
                    {speedOpen && (
                      <SpeedPicker
                        current={speed}
                        onClose={() => {
                          setSpeedOpen(false);
                        }}
                        onPick={(s) => {
                          changeSpeed(s);
                          setSpeedOpen(false);
                        }}
                      />
                    )}
                  </span>
                  {download}
                  {takeaway}
                </div>
              </div>
            </>
          ) : (
            <div className={styles.status}>
              {status !== null && (
                <Chip
                  icon={status.offline ? <IconCloudOff /> : undefined}
                  mono={status.mono}
                  tone={status.tone}
                >
                  {status.text}
                </Chip>
              )}
              {(view.status === "processing" ||
                view.status === "uploading") && (
                <span className={styles.statusMeter}>
                  <span
                    className={styles.statusFill}
                    style={{ width: `${String(view.progress)}%` }}
                  />
                </span>
              )}
              {view.status === "uploading" && (
                <div className={styles.statusNote}>
                  Не закрывайте приложение до конца загрузки
                </div>
              )}
              {view.error !== null && (
                <div className={styles.statusError}>{view.error}</div>
              )}
              <div className={styles.statusActions}>
                {(view.status === "upload-interrupted" ||
                  view.status === "upload-need-file") && (
                  <Button variant="secondary" onClick={actions.resumeUpload}>
                    Продолжить загрузку
                  </Button>
                )}
                {(view.status === "error" ||
                  view.status === "rejected" ||
                  view.status === "upload-failed") &&
                  (episode.duplicateOf === null ? (
                    <Button variant="secondary" onClick={actions.retry}>
                      <IconRetry />
                      Повторить
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        if (episode.duplicateOf !== null) {
                          void navigate(episodePath(episode.duplicateOf), {
                            replace: true,
                          });
                        }
                      }}
                    >
                      Открыть
                    </Button>
                  ))}
                {view.status !== "queued" && view.status !== "processing" && (
                  <Button variant="ghost" onClick={actions.remove}>
                    Удалить
                  </Button>
                )}
              </div>
              <div className={styles.tools}>{takeaway}</div>
            </div>
          )}
        </div>
      </section>

      <div className={styles.takeaways}>
        <EpisodeTakeaways episodeId={id} />
      </div>

      {actions.dialogs}
      {unsave && (
        <Confirm
          confirmLabel="Убрать"
          text="Выпуск останется в библиотеке и снова скачается по кнопке."
          title="Убрать с устройства?"
          onCancel={() => {
            setUnsave(false);
          }}
          onConfirm={() => {
            setUnsave(false);
            void removeFromDevice(id);
          }}
        />
      )}
    </div>
  );
}

function SpeedPicker({
  current,
  onPick,
  onClose,
}: {
  current: number;
  onPick: (speed: number) => void;
  onClose: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function onPointer(e: PointerEvent): void {
      if (
        e.target instanceof Node &&
        ref.current?.parentElement?.contains(e.target) !== true
      ) {
        onClose();
      }
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") {
        onClose();
      }
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className={styles.speeds}
      aria-label="Скорость"
      role="radiogroup"
    >
      {SPEEDS.map((s) => (
        <button
          key={s}
          className={
            s === current ? `${styles.speed} ${styles._on}` : styles.speed
          }
          aria-checked={s === current}
          role="radio"
          type="button"
          onClick={() => {
            onPick(s);
          }}
        >
          {speedLabel(s)}
        </button>
      ))}
    </div>
  );
}

function speedLabel(speed: number): string {
  return `${String(speed).replace(".", ",")}×`;
}

function isFromFeed(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    "from" in state &&
    state.from === "takeaways"
  );
}

export const onlyForTesting = { speedLabel, isFromFeed };
