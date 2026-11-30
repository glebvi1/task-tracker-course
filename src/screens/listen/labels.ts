import { placeLabel } from "#src/domain/listen.ts";
import type { EpisodeView } from "#src/listen/views.ts";

// Как статус выпуска называется словами. Чип стоит на месте длительности, пока выпуск не
// готов; тон — по правилу дизайна: акцентом только идущий процесс.

export type Tone = "accent" | "warn" | "danger" | "off";

export interface StatusLabel {
  text: string;
  tone: Tone;
  mono: boolean;
  offline: boolean;
}

export function statusLabel(view: EpisodeView): StatusLabel | null {
  switch (view.status) {
    case "ready": {
      return null;
    }
    case "waiting": {
      return { text: "Ждёт сети", tone: "off", mono: false, offline: true };
    }
    case "uploading": {
      return {
        text: `Загрузка · ${String(view.progress)} %`,
        tone: "accent",
        mono: true,
        offline: false,
      };
    }
    case "upload-interrupted":
    case "upload-need-file": {
      return {
        text: "Загрузка прервалась",
        tone: "warn",
        mono: false,
        offline: false,
      };
    }
    case "queued": {
      const place = view.episode.queuePlace;
      return {
        text: place === null ? "В очереди" : `В очереди · ${placeLabel(place)}`,
        tone: "off",
        mono: false,
        offline: false,
      };
    }
    case "processing": {
      return {
        text: `Обработка · ${String(view.progress)} %`,
        tone: "accent",
        mono: true,
        offline: false,
      };
    }
    case "rejected":
    case "upload-failed":
    case "error": {
      return { text: "Ошибка", tone: "danger", mono: false, offline: false };
    }
  }
}
