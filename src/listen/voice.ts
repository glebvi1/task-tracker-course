import { ApiError } from "#src/api/client.ts";
import * as api from "#src/api/listen.ts";
import { OfflineError } from "#src/api/listen.ts";

import { entryOf, hub, newId, without } from "./hub.ts";
import { type Draft, entries, type Recording, remove, write } from "./idb.ts";
import { wakeLock } from "./platform.ts";
import { appended } from "./rules.ts";
import { saveTakeaway, sync } from "./sync.ts";
import { takeawayById } from "./views.ts";

// Голосовые выводы и черновики. Запись — `MediaRecorder` в webm/opus, расшифровка — тот же
// `/api/voice/transcribe` с Groq и запасным Deepgram, что у голоса в задачах. Надиктованная запись не
// теряется: она ложится в IndexedDB раньше, чем уходит на расшифровку, и удаляется только
// после того, как текст дописан в вывод или черновик. Нет сети или провайдер не ответил —
// запись просто ждёт и расшифруется сама.

/** Одна запись — до 10 минут. За 30 секунд до предела таймер становится заметным. */
export const RECORD_LIMIT_MS = 10 * 60 * 1000;
export const RECORD_WARN_MS = RECORD_LIMIT_MS - 30 * 1000;

export interface RecorderState {
  phase: "idle" | "starting" | "recording";
  draftKey: string | null;
  startedAt: number;
  elapsedMs: number;
  /** Уровень звука 0–1 для индикатора. */
  level: number;
  /** Доступ к микрофону запрещён. */
  denied: boolean;
}

export const recorder = hub<RecorderState>({
  phase: "idle",
  draftKey: null,
  startedAt: 0,
  elapsedMs: 0,
  level: 0,
  denied: false,
});

export interface VoiceState {
  recordings: Readonly<Record<string, Recording>>;
  /** Какая запись сейчас на расшифровке. */
  transcribing: string | null;
}

export const voice = hub<VoiceState>({ recordings: {}, transcribing: null });

export const drafts = hub<Readonly<Record<string, Draft>>>({});

let started = false;
let session: {
  recorder: MediaRecorder;
  stream: MediaStream;
  parts: Blob[];
  context: AudioContext | null;
  frame: number;
  timer: ReturnType<typeof setInterval>;
  wake: WakeLockSentinel | null;
  episodeId: string;
  discard: boolean;
  done: Promise<string | null>;
} | null = null;
let pumping = false;

export async function startVoice(): Promise<void> {
  if (started) {
    return;
  }
  started = true;
  const [recordings, stored] = await Promise.all([
    entries("recordings").catch(() => []),
    entries("drafts").catch(() => []),
  ]);
  voice.set((s) => ({ ...s, recordings: Object.fromEntries(recordings) }));
  drafts.set(Object.fromEntries(stored));
  sync.subscribe(followRemaps);
  followRemaps();
  window.addEventListener("online", () => {
    void pumpTranscriptions();
  });
  setInterval(() => {
    void pumpTranscriptions();
  }, 20_000);
  document.addEventListener("visibilitychange", () => {
    // Свернули приложение или погас экран — запись останавливается, записанное сохраняется.
    if (document.visibilityState === "hidden" && session !== null) {
      void stopRecording();
    }
  });
  void pumpTranscriptions();
}

// ─── Черновики ─────────────────────────────────────────────────────────────────

export function saveDraft(draft: Draft): void {
  drafts.set((s) => ({ ...s, [draft.key]: draft }));
  void write("drafts", draft.key, draft).catch(() => undefined);
}

export function dropDraft(key: string): void {
  drafts.set((s) => without(s, key));
  void remove("drafts", key).catch(() => undefined);
}

// ─── Запись ────────────────────────────────────────────────────────────────────

export function microphoneAvailable(): boolean {
  return typeof MediaRecorder !== "undefined" && "mediaDevices" in navigator;
}

export async function startRecording(
  draftKey: string,
  episodeId: string,
): Promise<boolean> {
  if (session !== null || !microphoneAvailable()) {
    return false;
  }
  abortStart = false;
  recorder.set((s) => ({ ...s, phase: "starting", draftKey, denied: false }));
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
  } catch (e) {
    const denied =
      e instanceof DOMException &&
      (e.name === "NotAllowedError" || e.name === "SecurityError");
    recorder.set((s) => ({ ...s, phase: "idle", draftKey: null, denied }));
    return false;
  }
  // Пока браузер спрашивал микрофон, запись уже отменили или шторку закрыли: сессии тогда ещё
  // не было, и остановить было нечего — отказываемся здесь, не начав.
  if (startAborted()) {
    abortStart = false;
    for (const track of stream.getTracks()) {
      track.stop();
    }
    recorder.set((s) => ({ ...s, phase: "idle", draftKey: null }));
    return false;
  }

  const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
    ? "audio/webm;codecs=opus"
    : "";
  const media = new MediaRecorder(
    stream,
    mime === "" ? {} : { mimeType: mime },
  );
  const parts: Blob[] = [];
  media.addEventListener("dataavailable", (event) => {
    if (event.data.size > 0) {
      parts.push(event.data);
    }
  });

  const done = new Promise<string | null>((resolve) => {
    media.addEventListener("stop", () => {
      void finishRecording(resolve);
    });
  });

  const startedAt = Date.now();
  const timer = setInterval(() => {
    const elapsedMs = Date.now() - startedAt;
    recorder.set((s) => ({ ...s, elapsedMs }));
    if (elapsedMs >= RECORD_LIMIT_MS) {
      void stopRecording();
    }
  }, 250);

  const wake = await wakeLock()
    ?.request("screen")
    .catch(() => null);
  session = {
    recorder: media,
    stream,
    parts,
    context: null,
    frame: 0,
    timer,
    wake: wake ?? null,
    episodeId,
    discard: false,
    done,
  };
  meter(stream);
  media.start(1000);
  recorder.set((s) => ({
    ...s,
    phase: "recording",
    draftKey,
    startedAt,
    elapsedMs: 0,
  }));
  return true;
}

/** Остановить и сохранить. Возвращает id записи, если в ней что-то есть. */
export function stopRecording(): Promise<string | null> {
  const current = session;
  if (current === null) {
    abortIfStarting();
    return Promise.resolve(null);
  }
  if (current.recorder.state !== "inactive") {
    current.recorder.stop();
  }
  return current.done;
}

export function cancelRecording(): void {
  const current = session;
  if (current === null) {
    abortIfStarting();
    return;
  }
  current.discard = true;
  if (current.recorder.state !== "inactive") {
    current.recorder.stop();
  }
}

/** Браузер ещё спрашивает доступ к микрофону — запись не начнётся, когда он ответит. */
let abortStart = false;

/** Флаг читается функцией: между присваиванием и проверкой стоит wait, а анализ потока его не видит. */
function startAborted(): boolean {
  return abortStart;
}

function abortIfStarting(): void {
  if (recorder.get().phase === "starting") {
    abortStart = true;
  }
}

async function finishRecording(
  resolve: (id: string | null) => void,
): Promise<void> {
  const current = session;
  session = null;
  const draftKey = recorder.get().draftKey;
  recorder.set((s) => ({
    ...s,
    phase: "idle",
    draftKey: null,
    level: 0,
    elapsedMs: 0,
  }));
  if (current === null || draftKey === null) {
    resolve(null);
    return;
  }
  clearInterval(current.timer);
  cancelAnimationFrame(current.frame);
  for (const track of current.stream.getTracks()) {
    track.stop();
  }
  void current.context?.close().catch(() => undefined);
  void current.wake?.release().catch(() => undefined);

  const audio = new Blob(current.parts, {
    type: current.recorder.mimeType || "audio/webm",
  });
  if (current.discard || audio.size === 0) {
    resolve(null);
    return;
  }
  const recording: Recording = {
    id: newId(),
    episodeId: current.episodeId,
    draftKey,
    takeawayId: null,
    audio,
    createdAt: new Date().toISOString(),
    status: "pending",
  };
  await write("recordings", recording.id, recording).catch((e: unknown) => {
    console.error("запись голоса не сохранилась на устройстве:", e);
  });
  voice.set((s) => ({
    ...s,
    recordings: { ...s.recordings, [recording.id]: recording },
  }));
  resolve(recording.id);
  void pumpTranscriptions();
}

function meter(stream: MediaStream): void {
  if (session === null || typeof AudioContext === "undefined") {
    return;
  }
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  session.context = context;
  let last = 0;
  const step = (now: number): void => {
    if (session === null) {
      return;
    }
    if (now - last > 80) {
      last = now;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) {
        const centered = (sample - 128) / 128;
        sum += centered * centered;
      }
      const level = Math.min(1, Math.sqrt(sum / samples.length) * 4);
      recorder.set((s) => ({ ...s, level }));
    }
    session.frame = requestAnimationFrame(step);
  };
  session.frame = requestAnimationFrame(step);
}

// ─── Расшифровка ───────────────────────────────────────────────────────────────

/** Вывод сохранили раньше, чем пришла расшифровка, — текст допишется уже в него. */
export async function attachRecordings(
  draftKey: string,
  takeawayId: string,
): Promise<void> {
  const waiting = Object.values(voice.get().recordings).filter(
    (r) => r.draftKey === draftKey && r.takeawayId === null,
  );
  for (const recording of waiting) {
    const next = { ...recording, takeawayId };
    await write("recordings", next.id, next).catch(() => undefined);
    voice.set((s) => ({
      ...s,
      recordings: { ...s.recordings, [next.id]: next },
    }));
  }
}

export async function retryRecording(id: string): Promise<void> {
  const recording = entryOf(voice.get().recordings, id);
  if (recording === undefined) {
    return;
  }
  const next: Recording = { ...recording, status: "pending" };
  await write("recordings", id, next).catch(() => undefined);
  voice.set((s) => ({ ...s, recordings: { ...s.recordings, [id]: next } }));
  await pumpTranscriptions();
}

export async function dropRecording(id: string): Promise<void> {
  await remove("recordings", id).catch(() => undefined);
  voice.set((s) => ({ ...s, recordings: without(s.recordings, id) }));
}

export async function pumpTranscriptions(): Promise<void> {
  if (pumping || sync.get().library?.voice === false) {
    return;
  }
  pumping = true;
  try {
    const pending = Object.values(voice.get().recordings)
      .filter((r) => r.status === "pending")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const recording of pending) {
      voice.set((s) => ({ ...s, transcribing: recording.id }));
      let transcript: api.Transcript;
      try {
        transcript = await api.transcribeVoice(recording.audio);
      } catch (e) {
        if (
          e instanceof OfflineError ||
          (e instanceof ApiError && (e.status === 401 || e.status === 501))
        ) {
          break;
        }
        if (!(e instanceof ApiError)) {
          throw e;
        }
        // Сервер отверг саму запись (слишком большая, битая): повтор не поможет, но и очередь
        // из-за неё вставать не должна. Запись ждёт решения человека — как нераспознанная.
        const rejected: Recording = { ...recording, status: "empty" };
        await write("recordings", rejected.id, rejected).catch(() => undefined);
        voice.set((s) => ({
          ...s,
          recordings: { ...s.recordings, [rejected.id]: rejected },
        }));
        continue;
      }
      if (transcript.kind === "empty") {
        const next: Recording = { ...recording, status: "empty" };
        await write("recordings", next.id, next).catch(() => undefined);
        voice.set((s) => ({
          ...s,
          recordings: { ...s.recordings, [next.id]: next },
        }));
        continue;
      }
      apply(recording.id, transcript.text);
      await dropRecording(recording.id);
    }
  } finally {
    voice.set((s) => ({ ...s, transcribing: null }));
    pumping = false;
  }
}

function apply(recordingId: string, text: string): void {
  const recording = entryOf(voice.get().recordings, recordingId);
  if (recording === undefined) {
    return;
  }
  if (recording.takeawayId !== null) {
    const takeaway = takeawayById(sync.get(), recording.takeawayId);
    if (takeaway !== null) {
      void saveTakeaway({
        ...takeaway,
        text: appended(takeaway.text, text),
        updatedAt: new Date().toISOString(),
      });
    }
    return;
  }
  const draft = entryOf(drafts.get(), recording.draftKey);
  const base: Draft = draft ?? {
    key: recording.draftKey,
    episodeId: recording.episodeId,
    text: "",
    suggestedSec: null,
    general: true,
    updatedAt: new Date().toISOString(),
  };
  saveDraft({
    ...base,
    text: appended(base.text, text),
    updatedAt: new Date().toISOString(),
  });
}

export function recordingsFor(
  state: VoiceState,
  filter: { draftKey?: string; takeawayId?: string },
): Recording[] {
  return Object.values(state.recordings).filter(
    (r) =>
      (filter.draftKey === undefined ||
        (r.draftKey === filter.draftKey && r.takeawayId === null)) &&
      (filter.takeawayId === undefined || r.takeawayId === filter.takeawayId),
  );
}

/** Ссылка без сети оказалась дублем — черновик и записи переезжают к оригиналу вместе с выводами. */
function followRemaps(): void {
  const { remaps } = sync.get();
  for (const [from, to] of Object.entries(remaps)) {
    const draft = entryOf(drafts.get(), from);
    if (draft !== undefined) {
      dropDraft(from);
      if (entryOf(drafts.get(), to) === undefined) {
        saveDraft({ ...draft, key: to, episodeId: to });
      }
    }
    for (const recording of Object.values(voice.get().recordings)) {
      if (recording.episodeId !== from) {
        continue;
      }
      const next: Recording = {
        ...recording,
        episodeId: to,
        draftKey: recording.draftKey === from ? to : recording.draftKey,
      };
      void write("recordings", next.id, next).catch(() => undefined);
      voice.set((s) => ({
        ...s,
        recordings: { ...s.recordings, [next.id]: next },
      }));
    }
  }
}
