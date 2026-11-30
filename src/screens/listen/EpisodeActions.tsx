import { type JSX, type ReactNode, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { ApiError } from "#src/api/client.ts";
import * as api from "#src/api/listen.ts";
import {
  cancelDownload,
  removeFromDevice,
  startDownload,
} from "#src/listen/downloader.ts";
import { pause, player } from "#src/listen/player.ts";
import {
  addLink,
  adoptEpisode,
  dropLink,
  markPosition,
  notify,
  refresh,
  retryLink,
} from "#src/listen/sync.ts";
import {
  dismissUpload,
  hasFile,
  resume,
  resumeWithFile,
  startUploads,
} from "#src/listen/uploader.ts";
import type { EpisodeView } from "#src/listen/views.ts";
import {
  IconCheck,
  IconClose,
  IconDownload,
  IconEdit,
  IconExternal,
  IconRetry,
  IconTrash,
} from "#src/ui/icon.tsx";

import { Confirm } from "./Confirm.tsx";
import type { MenuItem } from "./Menu.tsx";
import { Rename } from "./Rename.tsx";
import { episodePath } from "./data.ts";

// Действия над выпуском — одни и те же в меню строки библиотеки и в меню плеера, поэтому
// собраны в один хук: пункты меню, кнопки «Повторить», «Удалить», «Продолжить» и диалоги,
// которые они открывают.
//
// Всё, что требует сервера (удалить, переименовать, повторить обработку), без сети
// выключено и подписано; отметка «прослушано» и скачивание — нет: первая ложится на
// устройство, второе ждёт сети само.

export interface EpisodeActions {
  items: MenuItem[];
  dialogs: ReactNode;
  retry: () => void;
  remove: () => void;
  /** «Продолжить» прерванную загрузку — с файлом из памяти или через выбор файла заново. */
  resumeUpload: () => void;
  /** «Добавить заново» удалённый выпуск. */
  readd: () => void;
}

export function useEpisodeActions(
  view: EpisodeView | null,
  online: boolean,
): EpisodeActions {
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileModeRef = useRef<"resume" | "readd">("resume");

  if (view === null) {
    return {
      items: [],
      dialogs: null,
      retry: noop,
      remove: noop,
      resumeUpload: noop,
      readd: noop,
    };
  }
  const { episode } = view;
  const offlineHint = online ? undefined : "нужна сеть";

  function retry(): void {
    if (view === null) {
      return;
    }
    if (view.status === "rejected") {
      void retryLink(view.id);
      return;
    }
    if (view.status === "upload-failed") {
      resumeUpload();
      return;
    }
    void api
      .retry(view.id)
      .then(adoptEpisode)
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 409) {
          fileModeRef.current = "readd";
          fileRef.current?.click();
          return;
        }
        notify(reasonOf(e, "Не удалось повторить"));
      });
  }

  function remove(): void {
    if (view === null) {
      return;
    }
    if (view.pendingLink) {
      void dropLink(view.id);
      return;
    }
    setConfirming(true);
  }

  function resumeUpload(): void {
    if (view === null) {
      return;
    }
    if (hasFile(view.id)) {
      resume(view.id);
      return;
    }
    fileModeRef.current = "resume";
    fileRef.current?.click();
  }

  function readd(): void {
    if (view === null) {
      return;
    }
    if (episode.origin === "file" || episode.sourceUrl === null) {
      fileModeRef.current = "readd";
      fileRef.current?.click();
      return;
    }
    void addLink(episode.sourceUrl).then((result) => {
      if (result.kind === "rejected") {
        notify(result.text);
      }
    });
  }

  async function confirmRemove(): Promise<void> {
    if (view === null) {
      return;
    }
    setConfirming(false);
    const id = view.id;
    if (view.status === "upload-failed" || view.status === "upload-need-file") {
      await dismissUpload(id);
    }
    try {
      if (player.get().episodeId === id) {
        pause();
      }
      await api.removeEpisode(id);
      await removeFromDevice(id);
      await refresh();
      notify(
        view.takeawayCount > 0
          ? "Аудио удалено, выводы остались"
          : "Выпуск удалён",
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        await refresh();
        return;
      }
      notify(reasonOf(e, "Не удалось удалить"));
    }
  }

  function markListened(): void {
    if (view === null) {
      return;
    }
    const before = { positionSec: view.positionSec, listened: view.listened };
    const duration = episode.durationSec ?? view.positionSec;
    void markPosition(
      view.id,
      { positionSec: duration, listened: true, at: now() },
      true,
    );
    notify("Отмечено прослушанным", {
      label: "Отменить",
      run: () => {
        void markPosition(view.id, { ...before, at: now() }, true);
      },
    });
  }

  function unmarkListened(): void {
    if (view === null) {
      return;
    }
    // После снятия отметки выпуск начинается с нуля.
    void markPosition(
      view.id,
      { positionSec: 0, listened: false, at: now() },
      true,
    );
  }

  const items: MenuItem[] = [];
  if (view.playable) {
    if (view.saved && view.downloadWanted) {
      items.push({
        key: "undownload",
        label: "Убрать с устройства",
        icon: <IconClose />,
        onSelect: () => {
          void removeFromDevice(view.id);
        },
      });
    } else if (view.downloadWanted) {
      items.push({
        key: "cancel",
        label: "Отменить скачивание",
        icon: <IconClose />,
        onSelect: () => {
          void cancelDownload(view.id);
        },
      });
    } else {
      items.push({
        key: "download",
        label: "Скачать",
        icon: <IconDownload />,
        onSelect: () => {
          void startDownload(episode);
        },
      });
    }
  }
  if (!view.pendingLink && !episode.removed) {
    items.push(
      view.listened
        ? {
            key: "unlisten",
            label: "Снять отметку",
            icon: <IconRetry />,
            onSelect: unmarkListened,
          }
        : {
            key: "listen",
            label: "Отметить прослушанным",
            icon: <IconCheck />,
            onSelect: markListened,
          },
    );
    items.push({
      key: "rename",
      label: "Переименовать",
      icon: <IconEdit />,
      disabled: !online,
      ...(offlineHint === undefined ? {} : { hint: offlineHint }),
      onSelect: () => {
        setRenaming(true);
      },
    });
  }
  if (episode.sourceUrl !== null) {
    const url = episode.sourceUrl;
    items.push({
      key: "source",
      label: "Открыть оригинал",
      icon: <IconExternal />,
      onSelect: () => {
        window.open(url, "_blank", "noopener,noreferrer");
      },
    });
  }
  if (!episode.removed) {
    const needsServer = !view.pendingLink;
    items.push({
      key: "remove",
      label: "Удалить",
      icon: <IconTrash />,
      danger: true,
      disabled: needsServer && !online,
      ...(needsServer && offlineHint !== undefined
        ? { hint: offlineHint }
        : {}),
      onSelect: remove,
    });
  }

  const dialogs: JSX.Element = (
    <>
      <input
        ref={fileRef}
        accept="audio/*,video/*"
        hidden
        type="file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file === undefined) {
            return;
          }
          if (fileModeRef.current === "resume") {
            const problem = resumeWithFile(view.id, file);
            if (problem !== null) {
              notify(problem);
            }
            return;
          }
          void startUploads([file], view.id).then((rejected) => {
            for (const r of rejected) {
              notify(`${r.fileName}: ${r.text}`);
            }
            void navigate(episodePath(view.id), { replace: true });
          });
        }}
      />
      {confirming && (
        <Confirm
          confirmLabel="Удалить"
          danger
          text={
            view.takeawayCount > 0
              ? `Аудио удалится, ${takeawaysLeft(view.takeawayCount)}`
              : "Аудио и позиция удалятся со всех устройств."
          }
          title="Удалить выпуск?"
          onCancel={() => {
            setConfirming(false);
          }}
          onConfirm={() => {
            void confirmRemove();
          }}
        />
      )}
      {renaming && (
        <Rename
          initial={episode.title}
          onCancel={() => {
            setRenaming(false);
          }}
          onSave={(title) => {
            setRenaming(false);
            void api
              .rename(view.id, title)
              .then(adoptEpisode)
              .catch((e: unknown) => {
                notify(reasonOf(e, "Не удалось переименовать"));
              });
          }}
        />
      )}
    </>
  );

  return { items, dialogs, retry, remove, resumeUpload, readd };
}

function takeawaysLeft(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) {
    return `${String(n)} вывод останется`;
  }
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${String(n)} вывода останутся`;
  }
  return `${String(n)} выводов останутся`;
}

function reasonOf(e: unknown, fallback: string): string {
  if (e instanceof api.OfflineError) {
    return "Нет сети — попробуйте, когда связь вернётся";
  }
  return e instanceof ApiError ? e.message : fallback;
}

function now(): string {
  return new Date().toISOString();
}

function noop(): void {
  // Выпуска нет — и действовать не над чем.
}

export const onlyForTesting = { takeawaysLeft };
