import { useMemo } from "react";

import type { Takeaway } from "#src/domain/listen.ts";
import { chunks } from "#src/listen/chunks.ts";
import { useHub } from "#src/listen/hub.ts";
import { sync } from "#src/listen/sync.ts";
import { uploads } from "#src/listen/uploader.ts";
import {
  type EpisodeView,
  episodeViews,
  takeawayList,
} from "#src/listen/views.ts";

// Подписки экранов раздела на ядро. Производные списки считаются в `useMemo` от целых
// состояний: выборка из хранилища обязана возвращать уже существующий объект.

export function useEpisodeViews(): EpisodeView[] {
  const state = useHub(sync, (s) => s);
  const index = useHub(chunks, (s) => s);
  const ups = useHub(uploads, (s) => s);
  return useMemo(() => episodeViews(state, index, ups), [state, index, ups]);
}

export function useEpisodeView(id: string): EpisodeView | null {
  const views = useEpisodeViews();
  return useMemo(() => views.find((v) => v.id === id) ?? null, [views, id]);
}

export function useTakeaways(): Takeaway[] {
  const state = useHub(sync, (s) => s);
  return useMemo(() => takeawayList(state), [state]);
}

/** Есть ли связь с сервером прямо сейчас — по последнему запросу и по мнению браузера. */
export function useOnline(): boolean {
  const online = useHub(sync, (s) => s.online);
  return online && (typeof navigator === "undefined" || navigator.onLine);
}

export function episodePath(id: string): string {
  return `/listen/${encodeURIComponent(id)}`;
}
