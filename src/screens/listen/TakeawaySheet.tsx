import {
  type JSX,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Location,
  type NavigateFunction,
  useLocation,
  useNavigate,
} from "react-router-dom";

import { clock } from "#src/domain/listen.ts";
import { hub, newId, useHub } from "#src/listen/hub.ts";
import type { Draft, Recording } from "#src/listen/idb.ts";
import { pause, play, player, positionOf } from "#src/listen/player.ts";
import { saveTakeaway, sync } from "#src/listen/sync.ts";
import { sheetOpened } from "#src/listen/updates.ts";
import {
  attachRecordings,
  cancelRecording,
  drafts,
  dropDraft,
  dropRecording,
  microphoneAvailable,
  recorder,
  recordingsFor,
  retryRecording,
  saveDraft,
  startRecording,
  stopRecording,
  voice,
} from "#src/listen/voice.ts";
import { Button } from "#src/ui/Button.tsx";
import { Chip } from "#src/ui/Chip.tsx";
import { Sheet } from "#src/ui/Sheet.tsx";
import { Empty } from "#src/ui/State.tsx";
import {
  IconClose,
  IconMic,
  IconPause,
  IconPlay,
  IconPlus,
  IconRetry,
  IconStop,
  IconTrash,
} from "#src/ui/icon.tsx";
import { useCoarse } from "#src/ui/pointer.ts";

import styles from "./TakeawaySheet.module.scss";
import { useEpisodeView, useOnline, useTakeaways } from "./data.ts";
import {
  canSave,
  draftIsBlank,
  draftKeyOf,
  initialDraft,
  levelBars,
  type SheetTarget,
  sheetTarget,
  takeawayFromDraft,
  timerLabel,
} from "./takeaway.ts";

// Шторка «Новый вывод» и «Вывод» (правка). Открытая шторка — запись истории с тем же адресом и
// `state.takeaway`: «назад» закрывает её, а не уводит с экрана выпуска, и шторку можно
// открыть с любого экрана раздела, не заводя ей маршрут.
//
// Источник правды для текста — черновик в памяти устройства (`drafts`), а не состояние
// компонента: туда же ядро само дописывает готовую расшифровку, и шторка, закрытая свайпом
// посреди мысли, откроется с того же места даже после перезагрузки телефона.

/** Только что сохранённый вывод: его запись в ленте подсвечивает себя и прокручивается в вид. */
export const freshTakeaway = hub<{ id: string; at: number } | null>(null);

export function openTakeawaySheet(
  navigate: NavigateFunction,
  location: Pick<Location, "hash" | "pathname" | "search" | "state">,
  target: SheetTarget,
): void {
  void navigate(`${location.pathname}${location.search}${location.hash}`, {
    state: { ...recordOf(location.state), takeaway: target },
  });
}

export function TakeawaySheetHost(): JSX.Element | null {
  const location = useLocation();
  const navigate = useNavigate();
  const target = sheetTarget(location.state);
  if (target === null) {
    return null;
  }
  return (
    <TakeawaySheet
      key={draftKeyOf(target)}
      target={target}
      onClose={() => {
        void navigate(-1);
      }}
    />
  );
}

function TakeawaySheet({
  target,
  onClose,
}: {
  target: SheetTarget;
  onClose: () => void;
}): JSX.Element {
  const { episodeId, takeawayId } = target;
  const key = draftKeyOf(target);
  const view = useEpisodeView(episodeId);
  const takeaways = useTakeaways();
  const original = useMemo(
    () =>
      takeawayId === null
        ? null
        : (takeaways.find((t) => t.id === takeawayId) ?? null),
    [takeaways, takeawayId],
  );
  const missing = takeawayId !== null && original === null;
  const playable = view?.playable === true;

  // Таймкод берётся в момент первого открытия черновика и дальше не едет вместе с плеером:
  // вывод — о том месте, где пришла мысль, а не о том, где закончили её записывать.
  const [opened, setOpened] = useState(() => openingOf(episodeId));
  const stored = useHub(drafts, (s): Draft | undefined => s[key]);
  const initial = useMemo(
    () =>
      initialDraft({
        key,
        episodeId,
        original,
        positionSec: playable ? opened.sec : null,
        now: opened.now,
      }),
    [key, episodeId, original, playable, opened],
  );
  const draft = stored ?? initial;

  const rec = useHub(recorder, (s) => s);
  const voiceState = useHub(voice, (s) => s);
  const recordings = useMemo(
    () => recordingsFor(voiceState, { draftKey: key }),
    [voiceState, key],
  );
  const voiceOn =
    useHub(sync, (s) => s.library?.voice !== false) && microphoneAvailable();
  const online = useOnline();
  const coarse = useCoarse();
  const mine = rec.draftKey === key && rec.phase !== "idle";
  const recordingNow = mine && rec.phase === "recording";

  const [triedMic, setTriedMic] = useState(false);
  const [saving, setSaving] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const mountedRef = useRef(false);
  // Какой выпуск поставили на паузу ради записи: он продолжит играть, когда шторку закроют.
  const resumeRef = useRef<string | null>(null);
  const originalRef = useRef(original);
  const saveRef = useRef(onSave);

  useEffect(() => {
    originalRef.current = original;
  }, [original]);

  useEffect(() => {
    saveRef.current = onSave;
  });

  // Пока шторка открыта, новая версия приложения не перезагрузит страницу посреди вывода.
  useEffect(() => sheetOpened(), []);

  useEffect(() => {
    mountedRef.current = true;
    return function leave() {
      mountedRef.current = false;
      const state = recorder.get();
      if (state.draftKey === key && state.phase !== "idle") {
        // Закрыли шторку посреди записи — записанное не теряется и расшифруется в черновик.
        void stopRecording();
      } else {
        dropIfBlank(key, originalRef.current);
      }
      const resume = resumeRef.current;
      resumeRef.current = null;
      if (resume !== null) {
        void play(resume);
      }
    };
  }, [key]);

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void saveRef.current();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  // `Sheet` намеренно берёт фокус себе. Под мышью шторку вывода открывают, чтобы печатать, и
  // каретка сразу в поле экономит клик; на телефоне поле не фокусируем — клавиатура закрыла
  // бы полэкрана раньше, чем человек решил, текстом он или голосом.
  useEffect(() => {
    if (coarse) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const field = textRef.current;
      if (field === null) {
        return;
      }
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [coarse]);

  // Поле растёт по содержимому: прокрутка внутри поля внутри прокручиваемой шторки — две
  // прокрутки в одной руке.
  useLayoutEffect(() => {
    const field = textRef.current;
    if (field === null) {
      return;
    }
    field.style.height = "auto";
    field.style.height = `${String(field.scrollHeight)}px`;
  }, [draft.text]);

  function update(patch: Partial<Pick<Draft, "general" | "text">>): void {
    saveDraft({ ...draft, ...patch, updatedAt: new Date().toISOString() });
  }

  async function onMic(): Promise<void> {
    if (recordingNow) {
      await stopRecording();
      return;
    }
    if (rec.phase !== "idle") {
      return;
    }
    setTriedMic(true);
    // Расшифровка дописывается в черновик из памяти устройства — без него ядро завело бы
    // новый, без таймкода.
    if (stored === undefined) {
      saveDraft(draft);
    }
    const { playing, episodeId: playingId } = player.get();
    const pausedNow = playing && playingId !== null ? playingId : null;
    if (pausedNow !== null) {
      pause();
      resumeRef.current ??= pausedNow;
    }
    const started = await startRecording(key, episodeId);
    if (!started && pausedNow !== null && resumeRef.current === pausedNow) {
      resumeRef.current = null;
      void play(pausedNow);
    }
    if (started && !mountedRef.current) {
      void stopRecording();
    }
  }

  async function onSave(): Promise<void> {
    const state = recorder.get();
    const recordingAtStart =
      state.draftKey === key && state.phase === "recording";
    if (saving || missing || !canSave(draft, recordings, recordingAtStart)) {
      return;
    }
    setSaving(true);
    if (recordingAtStart) {
      await stopRecording();
    }
    const current = storedDraft(key) ?? draft;
    const waiting = recordingsFor(voice.get(), { draftKey: key });
    if (!canSave(current, waiting, false)) {
      setSaving(false);
      return;
    }
    const takeaway = takeawayFromDraft(current, original, {
      id: newId(),
      now: new Date().toISOString(),
    });
    await saveTakeaway(takeaway).catch(logUnsaved);
    await attachRecordings(key, takeaway.id);
    // Расшифровка могла лечь в черновик, пока записи привязывались к выводу: после привязки
    // она пошла бы уже в вывод, а до неё — в черновик, который сейчас будет выброшен.
    const after = storedDraft(key);
    if (after !== undefined && after.text !== current.text) {
      await saveTakeaway({
        ...takeaway,
        text: after.text.trim(),
        updatedAt: new Date().toISOString(),
      }).catch(logUnsaved);
    }
    dropDraft(key);
    freshTakeaway.set({ id: takeaway.id, at: Date.now() });
    onClose();
  }

  function onDropDraft(): void {
    if (mine) {
      cancelRecording();
    }
    for (const r of recordings) {
      void dropRecording(r.id);
    }
    dropDraft(key);
    setOpened(openingOf(episodeId));
    setTriedMic(false);
  }

  const timer = timerLabel(rec.elapsedMs);
  const suggested = draft.suggestedSec;
  const savable =
    !missing && !saving && canSave(draft, recordings, recordingNow);
  const showDrop =
    recordings.length > 0 ||
    (stored !== undefined && !draftIsBlank(stored, original));

  const foot = (
    <>
      {voiceOn && (
        <button
          className={recordingNow ? `${styles.mic} ${styles._on}` : styles.mic}
          aria-label={recordingNow ? "Остановить запись" : "Записать голосом"}
          disabled={
            missing ||
            rec.phase === "starting" ||
            (rec.phase !== "idle" && !mine)
          }
          title={recordingNow ? "Остановить запись" : "Записать голосом"}
          type="button"
          onClick={() => {
            void onMic();
          }}
        >
          {recordingNow ? <IconStop /> : <IconMic />}
        </button>
      )}
      {recordingNow && (
        <>
          <span className={styles.level} aria-hidden>
            {levelBars(rec.level).map((bar) => (
              <span
                key={bar.id}
                className={styles.levelBar}
                style={{ height: `${String(bar.height)}px` }}
              />
            ))}
          </span>
          <span
            className={
              timer.warn ? `${styles.timer} ${styles._warn}` : styles.timer
            }
          >
            {timer.text}
          </span>
        </>
      )}
      <span className={styles.spacer} />
      {recordingNow && (
        <button
          className={styles.cancel}
          aria-label="Отменить запись"
          title="Отменить запись"
          type="button"
          onClick={cancelRecording}
        >
          <IconClose />
        </button>
      )}
      <Button
        className={styles.save}
        disabled={!savable}
        title="Сохранить · Ctrl+Enter"
        variant="primary"
        onClick={() => {
          void onSave();
        }}
      >
        Сохранить
      </Button>
    </>
  );

  const head = (
    <>
      <h3 className={styles.title}>
        {takeawayId === null ? "Новый вывод" : "Вывод"}
      </h3>
      <div className={styles.episode}>{view?.episode.title ?? ""}</div>
    </>
  );

  return (
    <Sheet foot={foot} head={head} onClose={onClose}>
      {missing ? (
        <Empty
          hint="Его удалили — возможно, на другом устройстве."
          title="Вывода больше нет"
        />
      ) : (
        <>
          {suggested !== null && (
            <div className={styles.timecode}>
              {draft.general ? (
                <button
                  className={styles.restore}
                  title="Вернуть таймкод"
                  type="button"
                  onClick={() => {
                    update({ general: false });
                  }}
                >
                  <IconPlus />
                  <span className={styles.restoreTime}>{clock(suggested)}</span>
                </button>
              ) : (
                <>
                  <Chip mono>{clock(suggested)}</Chip>
                  <button
                    className={styles.unset}
                    aria-label="Убрать таймкод"
                    title="Убрать таймкод"
                    type="button"
                    onClick={() => {
                      update({ general: true });
                    }}
                  >
                    <IconClose />
                  </button>
                </>
              )}
            </div>
          )}

          <textarea
            ref={textRef}
            className={styles.field}
            aria-label="Текст вывода"
            placeholder="Мысль по выпуску"
            rows={1}
            value={draft.text}
            onChange={(e) => {
              update({ text: e.target.value });
            }}
          />

          <div className={styles.under}>
            <div className={styles.status}>
              <DraftStatus
                connected={online}
                denied={triedMic && rec.denied && rec.phase === "idle"}
                recordings={recordings}
                transcribing={voiceState.transcribing}
              />
            </div>
            {showDrop && (
              <button
                className={styles.dropDraft}
                type="button"
                onClick={onDropDraft}
              >
                Удалить черновик
              </button>
            )}
          </div>
        </>
      )}
    </Sheet>
  );
}

/**
 * Статус под полем. «Расшифровываю…» стоит и за записью в очереди, пока сеть есть: для
 * человека это одно ожидание, а какая запись сейчас на сервере — внутренняя подробность.
 */
function DraftStatus({
  recordings,
  transcribing,
  connected: online,
  denied,
}: {
  recordings: readonly Recording[];
  transcribing: string | null;
  /** Не `online`: линтер принял бы проп с `on` в начале за обработчик события. */
  connected: boolean;
  denied: boolean;
}): JSX.Element | null {
  const pending = recordings.filter((r) => r.status === "pending");
  const empty = recordings.filter((r) => r.status === "empty");
  if (
    recordings.some((r) => r.id === transcribing) ||
    (pending.length > 0 && online)
  ) {
    return <span className={styles.note}>Расшифровываю…</span>;
  }
  if (pending.length > 0) {
    return (
      <>
        <span className={styles.note}>Расшифруется, когда появится сеть</span>
        {pending.map((r) => (
          <RecordingActions key={r.id} recording={r} />
        ))}
      </>
    );
  }
  if (empty.length > 0) {
    return (
      <>
        <span className={`${styles.note} ${styles._warn}`}>
          Речь не распознана
        </span>
        {empty.map((r) => (
          <RecordingActions key={r.id} recording={r} />
        ))}
      </>
    );
  }
  if (denied) {
    return (
      <span className={styles.note}>
        Нет доступа к микрофону — разрешите его в настройках сайта
      </span>
    );
  }
  return null;
}

/**
 * Кнопки у нерасшифрованной записи: переслушать всегда, а повторить и удалить — только у
 * нераспознанной: ждущая сети расшифруется сама.
 */
export function RecordingActions({
  recording,
}: {
  recording: Recording;
}): JSX.Element {
  const audio = useRecordingAudio(recording.audio);
  const label =
    audio.duration === null
      ? "Переслушать"
      : `Переслушать · ${clock(audio.duration)}`;
  return (
    <span className={styles.actions}>
      <button className={styles.inline} type="button" onClick={audio.toggle}>
        {audio.playing ? <IconPause /> : <IconPlay />}
        {label}
      </button>
      {recording.status === "empty" && (
        <>
          <button
            className={styles.inline}
            type="button"
            onClick={() => {
              void retryRecording(recording.id);
            }}
          >
            <IconRetry />
            Повторить
          </button>
          <button
            className={styles.inline}
            type="button"
            onClick={() => {
              void dropRecording(recording.id);
            }}
          >
            <IconTrash />
            Удалить
          </button>
        </>
      )}
    </span>
  );
}

function useRecordingAudio(audio: Blob): {
  playing: boolean;
  duration: number | null;
  toggle: () => void;
} {
  const elementRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(audio);
    const element = new Audio();
    element.preload = "metadata";
    let probing = false;

    function onMetadata(): void {
      if (Number.isFinite(element.duration)) {
        setDuration(element.duration);
        return;
      }
      // `MediaRecorder` пишет webm без длительности в заголовке, и Chrome узнаёт её, только
      // дочитав файл. Перемотка за край заставляет дочитать сразу, а не к концу прослушивания.
      probing = true;
      element.currentTime = Number.MAX_SAFE_INTEGER;
    }
    function onDuration(): void {
      if (probing && Number.isFinite(element.duration)) {
        probing = false;
        setDuration(element.duration);
        element.currentTime = 0;
      }
    }
    function onPlay(): void {
      setPlaying(true);
    }
    function onStop(): void {
      setPlaying(false);
    }

    element.addEventListener("loadedmetadata", onMetadata);
    element.addEventListener("durationchange", onDuration);
    element.addEventListener("timeupdate", onDuration);
    element.addEventListener("play", onPlay);
    element.addEventListener("pause", onStop);
    element.addEventListener("ended", onStop);
    element.src = url;
    elementRef.current = element;

    return () => {
      element.removeEventListener("loadedmetadata", onMetadata);
      element.removeEventListener("durationchange", onDuration);
      element.removeEventListener("timeupdate", onDuration);
      element.removeEventListener("play", onPlay);
      element.removeEventListener("pause", onStop);
      element.removeEventListener("ended", onStop);
      element.pause();
      element.removeAttribute("src");
      element.load();
      URL.revokeObjectURL(url);
      elementRef.current = null;
    };
  }, [audio]);

  function toggle(): void {
    const element = elementRef.current;
    if (element === null) {
      return;
    }
    if (!element.paused) {
      element.pause();
      return;
    }
    // Запись с голосом поверх играющего выпуска не разобрать.
    if (player.get().playing) {
      pause();
    }
    void element.play().catch(() => {
      setPlaying(false);
    });
  }

  return { playing, duration, toggle };
}

function openingOf(episodeId: string): { sec: number; now: string } {
  return { sec: positionOf(episodeId), now: new Date().toISOString() };
}

/**
 * Пустой черновик на устройстве не держим: иначе следующее «＋ Вывод» через час открылось бы
 * с таймкодом, на котором шторку когда-то открыли и сразу закрыли.
 */
function dropIfBlank(
  key: string,
  original: Parameters<typeof draftIsBlank>[1],
): void {
  const left = storedDraft(key);
  if (left === undefined) {
    return;
  }
  const hasRecordings =
    recordingsFor(voice.get(), { draftKey: key }).length > 0;
  if (!hasRecordings && draftIsBlank(left, original)) {
    dropDraft(key);
  }
}

/** Черновика по ключу может не быть — тип хранилища этого не выражает. */
function storedDraft(key: string): Draft | undefined {
  return drafts.get()[key];
}

function logUnsaved(e: unknown): void {
  console.error("вывод не сохранился на устройстве:", e);
}

function recordOf(state: unknown): Record<string, unknown> {
  return typeof state === "object" && state !== null ? { ...state } : {};
}
