import * as api from "#src/api/listen.ts";
import type { Episode } from "#src/domain/listen.ts";

import { audioUrl, chunkUrl, coverUrl } from "./audio-cache.ts";
import { chunks, noteChunk, savedFor } from "./chunks.ts";
import { entryOf, hub } from "./hub.ts";
import {
  chunkAt,
  freshest,
  inTail,
  type PositionMark,
  resumeAt,
  SKIP_SEC,
} from "./rules.ts";
import {
  adoptPulse,
  effectiveSpeed,
  failed,
  markPosition,
  refresh,
  setDevice,
  setSpeed,
  sync,
} from "./sync.ts";

// Плеер раздела. Один `<audio>` на всё приложение, вне React: звук не должен прерываться от
// перехода в «Проекты», а мини-плеера на других вкладках нет — управлять им можно из шторки
// уведомлений, с наушников и с экрана выпуска.
//
// Плеер всегда смотрит на адрес всего файла, а играет с устройства: ответы собирает service
// worker из кусков. Отсюда два штатных отказа без сети — «выпуск не скачан вовсе» и «дальше не
// скачано», и оба — не ошибка, а пауза с сообщением и тихое ожидание связи.

export type PlayerNotice = "not-saved" | "gap" | "other-device" | null;

export interface PlayerState {
  episodeId: string | null;
  playing: boolean;
  /** Плеер ждёт данных — показываем ожидание, а не «Играет». */
  waiting: boolean;
  positionSec: number;
  durationSec: number;
  notice: PlayerNotice;
  /** На другом устройстве дослушали дальше, чем начали здесь. */
  remoteAhead: number | null;
}

export const player = hub<PlayerState>({
  episodeId: null,
  playing: false,
  waiting: false,
  positionSec: 0,
  durationSec: 0,
  notice: null,
  remoteAhead: null,
});

/** Позиция на устройстве пишется не реже раза в 5 секунд — столько можно потерять при выключении. */
const SAVE_EVERY_MS = 5000;
const PULSE_EVERY_MS = 10_000;
const DEVICE_KEY = "tracker.listen.device";

let element: HTMLAudioElement | null = null;
let loaded: { id: string; rev: string; bytes: number } | null = null;
let lastSavedAt = 0;
/** Последняя отметка, поставленная здесь: на паузе при уходе досылается она, а не новая. */
let lastMark: { id: string; mark: PositionMark } | null = null;
let lastTime = 0;
/** Человек хочет, чтобы играло: пауза из-за дыры в кэше продолжится сама. */
let wanted = false;
let switching = false;
let claimAt = "";
let startMarkAt: string | null = null;
const ownMarks = new Set<string>();
let pulseTimer: ReturnType<typeof setInterval> | null = null;
let pulseSince = new Date().toISOString();
let recoverTimer: ReturnType<typeof setTimeout> | null = null;
let recoverDelay = 0;

export function deviceId(): string {
  const stored = window.localStorage.getItem(DEVICE_KEY);
  if (stored !== null) {
    return stored;
  }
  const created = crypto.randomUUID();
  window.localStorage.setItem(DEVICE_KEY, created);
  return created;
}

export function startPlayer(): void {
  if (element !== null) {
    return;
  }
  const audio = document.createElement("audio");
  audio.preload = "auto";
  audio.hidden = true;
  document.body.append(audio);
  element = audio;

  audio.addEventListener("playing", () => {
    recoverDelay = 0;
    player.set((s) => ({ ...s, playing: true, waiting: false, notice: null }));
    mediaState("playing");
  });
  audio.addEventListener("play", () => {
    wanted = true;
    player.set((s) => ({ ...s, playing: true }));
  });
  audio.addEventListener("waiting", () => {
    player.set((s) => ({ ...s, waiting: true }));
  });
  audio.addEventListener("pause", onPause);
  audio.addEventListener("timeupdate", onTime);
  audio.addEventListener("durationchange", () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      player.set((s) => ({ ...s, durationSec: audio.duration }));
    }
  });
  audio.addEventListener("ended", onEnded);
  audio.addEventListener("error", () => {
    onGap();
  });

  window.addEventListener("online", () => {
    if (player.get().notice === "gap" || player.get().notice === "not-saved") {
      recoverDelay = 0;
      recover();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      saveNow(true);
    }
  });
  window.addEventListener("pagehide", () => {
    saveNow(true);
  });

  sync.subscribe(watchRemote);
  mediaActions();
}

// ─── Команды ───────────────────────────────────────────────────────────────────

export async function play(id: string): Promise<void> {
  const audio = requireElement();
  const state = sync.get();
  const episode = episodeOf(id);
  if (episode?.audio == null || episode.removed || episode.status !== "ready") {
    return;
  }
  const { rev, bytes } = episode.audio;
  const same = loaded?.id === id && loaded.rev === rev && !audio.ended;
  const pausedAt = entryOf(state.device, id)?.pausedAt ?? null;
  const mark = freshest(episode, state.positions[id] ?? null);

  let from: number;
  if (same) {
    from = resumeAt(audio.currentTime, pausedAt, Date.now());
  } else if (mark === null || mark.listened) {
    // Открыл прослушанный выпуск и нажал ▶ — он играет с начала.
    from = 0;
  } else {
    from = resumeAt(mark.positionSec, pausedAt, Date.now());
  }

  const duration = episode.durationSec ?? 0;
  const need = duration > 0 ? chunkAt((from / duration) * bytes) : 0;
  const have = savedFor(chunks.get(), id, rev);
  if (!navigator.onLine && !have.has(need)) {
    if (!same) {
      unload();
    }
    player.set((s) => ({
      ...s,
      episodeId: id,
      playing: false,
      positionSec: from,
      durationSec: duration,
      notice: have.size === 0 ? "not-saved" : "gap",
    }));
    wanted = true;
    // Возврат сети ловится не событием `online` — на телефоне оно ненадёжно, — а повторами.
    scheduleRecover();
    return;
  }

  if (!same) {
    if (loaded !== null) {
      saveNow(true);
    }
    switching = true;
    audio.src = audioUrl(id, rev, bytes);
    loaded = { id, rev, bytes };
    ownMarks.clear();
    switching = false;
    startMarkAt = mark?.at ?? null;
  }
  audio.playbackRate = effectiveSpeed(state);
  audio.preservesPitch = true;
  audio.currentTime = from;
  lastTime = from;
  wanted = true;
  claimAt = "";
  player.set({
    episodeId: id,
    playing: false,
    waiting: true,
    positionSec: from,
    durationSec: duration,
    notice: null,
    remoteAhead: null,
  });
  mediaMetadata(episode);
  void setDevice(id, { lastListenedAt: Date.now(), pausedAt: null });
  // Стартовую отметку пишем, только чтобы снять «прослушано». Отметка с меткой «сейчас» по
  // last-write-wins затёрла бы более позднюю позицию другого устройства, которую это устройство
  // ещё не получило. Свежая библиотека спрашивается тут же — ради плашки «Перейти».
  if (mark?.listened === true) {
    record(id, { positionSec: from, listened: false }, true);
  }
  void refresh();
  void api
    .claimPlayback(deviceId(), id, new Date().toISOString())
    .then((claim) => {
      claimAt = claim.at;
    })
    .catch(() => undefined);
  startPulse();

  try {
    await audio.play();
  } catch (e) {
    if (e instanceof DOMException && e.name === "NotAllowedError") {
      wanted = false;
      player.set((s) => ({ ...s, playing: false, waiting: false }));
      return;
    }
    if (!(e instanceof DOMException && e.name === "AbortError")) {
      onGap();
    }
  }
}

export function pause(): void {
  wanted = false;
  element?.pause();
  const { notice } = player.get();
  if (notice === "gap" || notice === "not-saved") {
    player.set((s) => ({ ...s, notice: null }));
  }
}

export function toggle(id: string): void {
  const state = player.get();
  if (state.episodeId === id && (state.playing || wanted)) {
    pause();
    return;
  }
  void play(id);
}

/** Ручная перемотка. Меняет «свежесть» позиции — это такое же действие, как прослушивание. */
export function seek(id: string, sec: number): void {
  const episode = episodeOf(id);
  const duration = episode?.durationSec ?? 0;
  const target = Math.max(
    0,
    duration > 0 ? Math.min(sec, duration - 0.5) : sec,
  );
  if (loaded?.id === id && element !== null) {
    element.currentTime = target;
    lastTime = target;
    player.set((s) => ({ ...s, positionSec: target, remoteAhead: null }));
    if (player.get().notice === "gap" && wanted) {
      recoverDelay = 0;
      recover();
    }
  } else if (player.get().episodeId === id) {
    player.set((s) => ({ ...s, positionSec: target, notice: null }));
  }
  record(id, { positionSec: target, listened: false }, true);
  // После ручной перемотки отмотка «после долгой паузы» не нужна: место выбрано только что.
  void setDevice(id, { pausedAt: Date.now() });
}

export function skip(id: string, delta: number): void {
  seek(id, positionOf(id) + delta);
}

/**
 * Нажатие на таймкод вывода. Играет этот выпуск — перематывает и играет дальше; не играет —
 * только ставит место, воспроизведение само не начинается; играет другой — тот продолжает
 * играть, пока не нажмут ▶ на этом.
 */
export function jumpTo(id: string, sec: number): void {
  seek(id, sec);
}

export function changeSpeed(speed: number): void {
  void setSpeed(speed);
  if (element !== null) {
    element.playbackRate = speed;
  }
}

/** Текущая позиция выпуска: у загруженного — из плеера, у остальных — последняя известная. */
export function positionOf(id: string): number {
  if (loaded?.id === id && element !== null) {
    return element.currentTime;
  }
  const episode = episodeOf(id);
  if (episode === null) {
    return 0;
  }
  const mark = freshest(episode, sync.get().positions[id] ?? null);
  return mark?.positionSec ?? 0;
}

export function isPlaying(): boolean {
  return player.get().playing || (wanted && player.get().notice === null);
}

export function acceptRemote(): void {
  const { remoteAhead, episodeId } = player.get();
  if (remoteAhead === null || episodeId === null) {
    return;
  }
  seek(episodeId, remoteAhead);
}

// ─── События плеера ────────────────────────────────────────────────────────────

function onPause(): void {
  if (switching || loaded === null || element === null || element.ended) {
    return;
  }
  player.set((s) => ({ ...s, playing: false, waiting: false }));
  mediaState("paused");
  const position = element.currentTime;
  const duration = durationOf();
  // Остановка в последних 30 секундах — дослушал.
  record(
    loaded.id,
    { positionSec: position, listened: inTail(position, duration) },
    true,
  );
  void setDevice(loaded.id, { pausedAt: Date.now() });
  if (!wanted) {
    stopPulse();
  }
}

function onTime(): void {
  if (element === null || loaded === null) {
    return;
  }
  const position = element.currentTime;
  lastTime = position;
  player.set((s) =>
    Math.abs(s.positionSec - position) < 0.25
      ? s
      : { ...s, positionSec: position },
  );
  if (!element.paused && Date.now() - lastSavedAt >= SAVE_EVERY_MS) {
    record(loaded.id, { positionSec: position, listened: false }, false);
    void setDevice(loaded.id, { lastListenedAt: Date.now() });
    mediaPosition();
  }
}

function onEnded(): void {
  if (loaded === null) {
    return;
  }
  wanted = false;
  const duration = durationOf();
  record(loaded.id, { positionSec: duration, listened: true }, true);
  void setDevice(loaded.id, { pausedAt: Date.now() });
  player.set((s) => ({
    ...s,
    playing: false,
    waiting: false,
    positionSec: duration,
  }));
  mediaState("paused");
  stopPulse();
}

/** Данные кончились: без сети — пауза с сообщением и тихие попытки докачать нужный кусок. */
function onGap(): void {
  if (loaded === null) {
    return;
  }
  const have = savedFor(chunks.get(), loaded.id, loaded.rev);
  player.set((s) => ({
    ...s,
    playing: false,
    waiting: false,
    notice: have.size === 0 ? "not-saved" : "gap",
  }));
  mediaState("paused");
  record(loaded.id, { positionSec: lastTime, listened: false }, true);
  scheduleRecover();
}

function scheduleRecover(): void {
  if (recoverTimer !== null) {
    return;
  }
  recoverDelay = Math.min(30_000, recoverDelay === 0 ? 2000 : recoverDelay * 2);
  recoverTimer = setTimeout(() => {
    recoverTimer = null;
    recover();
  }, recoverDelay);
}

function recover(): void {
  const target = loaded ?? currentUnloaded();
  if (target === null || element === null) {
    return;
  }
  const { id, rev, bytes } = target;
  const duration = durationOf() || (episodeOf(id)?.durationSec ?? 0);
  const at = player.get().positionSec || lastTime;
  const n = duration > 0 ? chunkAt((at / duration) * bytes) : 0;
  void fetch(chunkUrl(id, rev, n), { cache: "no-store" })
    .then(async (res) => {
      if (res.status === 401 || res.status === 404) {
        // Вход истёк или выпуск удалили: повтор не поможет, ждать нечего.
        wanted = false;
        player.set((s) => ({ ...s, notice: null }));
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${String(res.status)}`);
      }
      await res.arrayBuffer();
      noteChunk(id, rev, n);
      player.set((s) => ({ ...s, notice: null }));
      if (!wanted) {
        return;
      }
      if (loaded?.id === id) {
        const audio = requireElement();
        switching = true;
        audio.src = audioUrl(id, rev, bytes);
        switching = false;
        audio.currentTime = at;
        audio.playbackRate = effectiveSpeed(sync.get());
        await audio.play();
      } else {
        await play(id);
      }
    })
    .catch(() => {
      scheduleRecover();
    });
}

function currentUnloaded(): { id: string; rev: string; bytes: number } | null {
  const { episodeId } = player.get();
  const episode = episodeId === null ? null : episodeOf(episodeId);
  return episode?.audio == null
    ? null
    : { id: episode.id, rev: episode.audio.rev, bytes: episode.audio.bytes };
}

// ─── Позиция ───────────────────────────────────────────────────────────────────

function record(
  id: string,
  mark: Omit<PositionMark, "at">,
  urgent: boolean,
): void {
  const at = new Date().toISOString();
  ownMarks.add(at);
  lastSavedAt = Date.now();
  lastMark = { id, mark: { ...mark, at } };
  void markPosition(id, { ...mark, at }, urgent);
}

/**
 * Страница уходит или выпуск сменился. Новая отметка ставится, только если звук играл: отметка
 * на паузе с меткой «сейчас» по last-write-wins затёрла бы место, до которого тем временем
 * дослушали на другом устройстве, — свежесть меняют только прослушивание и перемотка. На паузе
 * досылается последняя отметка как есть, со своим прежним временем.
 */
function saveNow(leaving: boolean): void {
  if (loaded === null || element === null) {
    return;
  }
  if (element.paused) {
    if (leaving && lastMark?.id === loaded.id) {
      void api
        .savePosition(lastMark.id, lastMark.mark, true)
        .catch(() => undefined);
    }
    return;
  }
  record(
    loaded.id,
    { positionSec: element.currentTime, listened: false },
    true,
  );
  if (leaving && lastMark !== null) {
    // Страница уходит — IndexedDB может не успеть, запрос с `keepalive` переживёт закрытие.
    void api
      .savePosition(lastMark.id, lastMark.mark, true)
      .catch(() => undefined);
  }
}

/**
 * Свежая позиция с другого устройства или захват воспроизведения. Звук сам не прыгает:
 * «другое устройство дослушало дальше» — плашка с «Перейти», «играет на другом» — пауза.
 */
function watchRemote(): void {
  const { library } = sync.get();
  if (loaded === null || library === null) {
    return;
  }
  const { playback } = library;
  if (
    playback !== null &&
    playback.deviceId !== deviceId() &&
    playback.at > claimAt &&
    playback.at !== "" &&
    claimAt !== "" &&
    player.get().playing
  ) {
    wanted = false;
    element?.pause();
    player.set((s) => ({ ...s, notice: "other-device" }));
    stopPulse();
    return;
  }
  const episode = library.episodes.find((e) => e.id === loaded?.id);
  if ((episode === undefined || episode.removed) && !player.get().playing) {
    // Выпуск удалили на другом устройстве: он доиграл до остановки — теперь выгружаем, чтобы
    // уборка освободила место.
    wanted = false;
    unload();
    player.set((s) => ({
      ...s,
      episodeId: null,
      notice: null,
      remoteAhead: null,
    }));
    return;
  }
  if (
    episode?.positionAt == null ||
    ownMarks.has(episode.positionAt) ||
    (startMarkAt !== null && episode.positionAt <= startMarkAt)
  ) {
    return;
  }
  // Позиция пришла позже старта, но записана раньше — её слушали на другом устройстве до
  // того, как здесь нажали ▶.
  if (Math.abs(episode.positionSec - positionOf(episode.id)) > 10) {
    player.set((s) =>
      s.remoteAhead === episode.positionSec
        ? s
        : { ...s, remoteAhead: episode.positionSec },
    );
  }
}

function startPulse(): void {
  if (pulseTimer !== null) {
    return;
  }
  pulseTimer = setInterval(() => {
    const since = pulseSince;
    void api
      .pulse(since)
      .then((pulse) => {
        pulseSince = pulse.now;
        adoptPulse(pulse);
      })
      .catch(failed);
  }, PULSE_EVERY_MS);
}

function stopPulse(): void {
  if (pulseTimer !== null) {
    clearInterval(pulseTimer);
    pulseTimer = null;
  }
}

// ─── Шторка уведомлений и наушники ─────────────────────────────────────────────

function mediaActions(): void {
  if (!("mediaSession" in navigator)) {
    return;
  }
  const session = navigator.mediaSession;
  const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
    [
      "play",
      () => {
        current((id) => void play(id));
      },
    ],
    [
      "pause",
      () => {
        pause();
      },
    ],
    [
      "seekbackward",
      () => {
        current((id) => {
          skip(id, -SKIP_SEC);
        });
      },
    ],
    [
      "seekforward",
      () => {
        current((id) => {
          skip(id, SKIP_SEC);
        });
      },
    ],
    // «Следующий» и «предыдущий» с наушников и из шторки — это ±15 секунд: очереди выпусков нет.
    [
      "previoustrack",
      () => {
        current((id) => {
          skip(id, -SKIP_SEC);
        });
      },
    ],
    [
      "nexttrack",
      () => {
        current((id) => {
          skip(id, SKIP_SEC);
        });
      },
    ],
    [
      "seekto",
      (details) => {
        current((id) => {
          if (details.seekTime !== undefined) {
            seek(id, details.seekTime);
          }
        });
      },
    ],
  ];
  for (const [action, handler] of handlers) {
    try {
      session.setActionHandler(action, handler);
    } catch {
      // Браузер не знает действие — остальные всё равно работают.
    }
  }
}

function current(run: (id: string) => void): void {
  const { episodeId } = player.get();
  if (episodeId !== null) {
    run(episodeId);
  }
}

function mediaMetadata(episode: Episode): void {
  if (!("mediaSession" in navigator)) {
    return;
  }
  navigator.mediaSession.metadata = new MediaMetadata({
    title: episode.title,
    artist: episode.author,
    album: "Трекер",
    artwork:
      episode.coverRev === null
        ? [{ src: "/icon-512.png", sizes: "512x512", type: "image/png" }]
        : [
            {
              src: coverUrl(episode.id, episode.coverRev),
              sizes: "512x512",
              type: "image/jpeg",
            },
          ],
  });
}

function mediaState(state: MediaSessionPlaybackState): void {
  if ("mediaSession" in navigator) {
    navigator.mediaSession.playbackState = state;
    mediaPosition();
  }
}

function mediaPosition(): void {
  if (!("mediaSession" in navigator) || element === null) {
    return;
  }
  const duration = durationOf();
  if (duration <= 0) {
    return;
  }
  try {
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: element.playbackRate,
      position: Math.min(element.currentTime, duration),
    });
  } catch {
    // Позиция на миг вышла за длительность при перемотке — следующий тик поправит.
  }
}

// ─── Мелочи ────────────────────────────────────────────────────────────────────

function episodeOf(id: string): Episode | null {
  return sync.get().library?.episodes.find((e) => e.id === id) ?? null;
}

function durationOf(): number {
  if (
    element !== null &&
    Number.isFinite(element.duration) &&
    element.duration > 0
  ) {
    return element.duration;
  }
  return loaded === null ? 0 : (episodeOf(loaded.id)?.durationSec ?? 0);
}

function unload(): void {
  if (element === null) {
    return;
  }
  switching = true;
  element.pause();
  element.removeAttribute("src");
  element.load();
  switching = false;
  loaded = null;
}

function requireElement(): HTMLAudioElement {
  if (element === null) {
    startPlayer();
  }
  if (element === null) {
    throw new Error("плеер не создан");
  }
  return element;
}
