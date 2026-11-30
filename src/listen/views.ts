import type { Episode, EpisodeStatus, Takeaway } from "#src/domain/listen.ts";

import { type ChunkIndex, savedFor } from "./chunks.ts";
import { entryOf } from "./hub.ts";
import type { PendingLink } from "./idb.ts";
import { freshest, offlineRunSec, type Shelved } from "./rules.ts";
import type { SyncState } from "./sync.ts";
import type { UploadInfo } from "./uploader.ts";

// Как выпуск и выводы видит экран: серверный снимок, поверх него всё неотправленное с
// устройства и то, что лежит в кэше. Чистые функции от состояний ядра — экраны зовут их в
// `useMemo`, а правила остаются проверяемыми без браузера.

export type ViewStatus =
  | EpisodeStatus
  /** Ссылка ещё не дошла до сервера. */
  | "waiting"
  /** Сервер отверг ссылку окончательно. */
  | "rejected"
  | "upload-interrupted"
  | "upload-need-file"
  | "upload-failed";

export interface EpisodeView extends Shelved {
  episode: Episode;
  status: ViewStatus;
  /** Текст ошибки для «Ошибка» и отказов загрузки. */
  error: string | null;
  /** Процент для загрузки и обработки. */
  progress: number;
  playable: boolean;
  chunkTotal: number;
  savedCount: number;
  downloadWanted: boolean;
  /** Сколько можно слушать без сети с текущей позиции. */
  offlineSec: number;
  takeawayCount: number;
  lastListenedAt: number | null;
  pendingLink: boolean;
}

export function episodeViews(
  state: SyncState,
  index: ChunkIndex,
  uploads: Readonly<Record<string, UploadInfo>>,
): EpisodeView[] {
  const takeaways = takeawayList(state);
  const counts = new Map<string, number>();
  for (const t of takeaways) {
    counts.set(t.episodeId, (counts.get(t.episodeId) ?? 0) + 1);
  }

  const server = state.library?.episodes ?? [];
  const known = new Set(server.map((e) => e.id));
  const synthetic = [
    ...Object.values(state.links)
      .filter((l) => !known.has(l.episodeId))
      .map(linkEpisode),
    ...Object.values(uploads)
      .filter((u) => !known.has(u.episodeId))
      .map(uploadEpisode),
  ];

  return [...server, ...synthetic].map((raw) => {
    const mark = freshest(raw, entryOf(state.positions, raw.id) ?? null);
    const episode: Episode =
      mark === null
        ? raw
        : {
            ...raw,
            positionSec: mark.positionSec,
            listened: mark.listened,
            positionAt: mark.at,
          };
    const upload = entryOf(uploads, episode.id) ?? null;
    const link = entryOf(state.links, episode.id) ?? null;
    const chunkTotal = episode.audio?.chunks ?? 0;
    const have =
      episode.audio === null
        ? new Set<number>()
        : savedFor(index, episode.id, episode.audio.rev);
    const device = entryOf(state.device, episode.id);
    const { status, error, progress } = statusOf(episode, link, upload);
    return {
      id: episode.id,
      title: episode.title,
      author: episode.author,
      createdAt: episode.createdAt,
      positionSec: episode.positionSec,
      listened: episode.listened,
      positionAt: episode.positionAt,
      saved: chunkTotal > 0 && have.size >= chunkTotal,
      downloaded:
        device?.download === true && chunkTotal > 0 && have.size >= chunkTotal,
      episode,
      status,
      error,
      progress,
      playable:
        episode.status === "ready" &&
        episode.audio !== null &&
        !episode.removed,
      chunkTotal,
      savedCount: have.size,
      downloadWanted: device?.download === true,
      offlineSec: offlineRunSec(
        episode.positionSec,
        episode.durationSec ?? 0,
        chunkTotal,
        have,
      ),
      takeawayCount: counts.get(episode.id) ?? 0,
      lastListenedAt: device?.lastListenedAt ?? null,
      pendingLink: link !== null,
    };
  });
}

function statusOf(
  episode: Episode,
  link: PendingLink | null,
  upload: UploadInfo | null,
): { status: ViewStatus; error: string | null; progress: number } {
  if (link !== null) {
    return link.error === null
      ? { status: "waiting", error: null, progress: 0 }
      : { status: "rejected", error: link.error, progress: 0 };
  }
  if (upload !== null) {
    const progress =
      upload.size === 0 ? 0 : Math.floor((upload.received / upload.size) * 100);
    switch (upload.phase) {
      case "interrupted": {
        return { status: "upload-interrupted", error: null, progress };
      }
      case "need-file": {
        return { status: "upload-need-file", error: null, progress };
      }
      case "failed": {
        return { status: "upload-failed", error: upload.error, progress };
      }
      case "starting":
      case "running": {
        return { status: "uploading", error: null, progress };
      }
    }
  }
  return {
    status: episode.status,
    error: episode.error,
    progress: episode.progress,
  };
}

function linkEpisode(link: PendingLink): Episode {
  return {
    ...blankEpisode(link.episodeId, link.at),
    origin: "link",
    sourceUrl: link.url,
    title: shortUrl(link.url),
  };
}

function uploadEpisode(upload: UploadInfo): Episode {
  return {
    ...blankEpisode(upload.episodeId, upload.startedAt),
    origin: "file",
    title: upload.fileName.replace(/\.[^.]+$/, ""),
    status: "uploading",
  };
}

function blankEpisode(id: string, createdAt: string): Episode {
  return {
    id,
    origin: "link",
    sourceUrl: null,
    title: "",
    author: "",
    coverRev: null,
    durationSec: null,
    publishedOn: null,
    status: "queued",
    progress: 0,
    queuePlace: null,
    error: null,
    duplicateOf: null,
    audio: null,
    upload: null,
    removed: false,
    listened: false,
    positionSec: 0,
    positionAt: null,
    createdAt,
  };
}

export function shortUrl(url: string): string {
  if (!URL.canParse(url)) {
    return url;
  }
  const parsed = new URL(url);
  const tail = `${parsed.pathname}${parsed.search}`;
  return `${parsed.hostname.replace(/^www\./, "")}${tail.length > 1 ? tail : ""}`;
}

/** Выводы, какими их видит устройство: серверные плюс неотправленные правки и удаления. */
export function takeawayList(state: SyncState): Takeaway[] {
  const ops = state.takeawayOps;
  const base = (state.library?.takeaways ?? []).filter((t) => !(t.id in ops));
  const local = Object.values(ops).flatMap((op) =>
    op.kind === "put" ? [op.takeaway] : [],
  );
  return [...base, ...local].map((t) => {
    const to = entryOf(state.remaps, t.episodeId);
    return to === undefined ? t : { ...t, episodeId: to };
  });
}

export function takeawayById(state: SyncState, id: string): Takeaway | null {
  return takeawayList(state).find((t) => t.id === id) ?? null;
}
