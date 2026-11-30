import { describe, expect, it } from "vitest";

import {
  ffmpegProgress,
  fileMeta,
  linkInfo,
  networkChoice,
  sourceRegion,
  ytdlpProgress,
} from "./media.ts";

// Разбор вывода `yt-dlp`, `ffprobe` и `ffmpeg`. Образцы — сокращённые настоящие ответы: поля
// названы так, как их отдают инструменты, лишние выброшены.

describe(linkInfo, () => {
  it("видео: ключ из экстрактора, автор, дата и ссылка", () => {
    expect(
      linkInfo({
        _type: "video",
        id: "c6cc4d620b1d4338901770a44b3e82f4",
        extractor_key: "Rutube",
        title: "Rick Astley - Never Gonna Give You Up",
        channel: null,
        uploader: "Cyber Potato",
        duration: 212,
        upload_date: "20220324",
        webpage_url:
          "https://rutube.ru/video/c6cc4d620b1d4338901770a44b3e82f4/",
        live_status: "not_live",
        formats: [{ format_id: "m3u8-1" }],
      }),
    ).toStrictEqual({
      kind: "single",
      mediaKey: "rutube:c6cc4d620b1d4338901770a44b3e82f4",
      extractor: "Rutube",
      title: "Rick Astley - Never Gonna Give You Up",
      author: "Cyber Potato",
      durationSec: 212,
      publishedOn: "2022-03-24",
      sourceUrl: "https://rutube.ru/video/c6cc4d620b1d4338901770a44b3e82f4/",
    });
  });

  it("ключ YouTube совпадает с ключом из ссылки", () => {
    const info = linkInfo({ id: "dQw4w9WgXcQ", extractor_key: "Youtube" });
    expect(info).toMatchObject({
      kind: "single",
      mediaKey: "youtube:dQw4w9WgXcQ",
    });
  });

  it("прямой mp3: нет ни длительности, ни автора — поля пустые, а не выдуманные", () => {
    expect(
      linkInfo({
        id: "lex_ai_dhh_2",
        extractor_key: "Generic",
        title: "lex_ai_dhh_2",
        release_timestamp: 1_700_000_000,
      }),
    ).toMatchObject({
      kind: "single",
      author: null,
      durationSec: null,
      publishedOn: "2023-11-14",
    });
  });

  it("плейлист, канал, пост VK без видео — коллекция", () => {
    expect(linkInfo({ _type: "playlist", id: "@lexfridman" })).toStrictEqual({
      kind: "collection",
    });
    expect(
      linkInfo({ _type: "playlist", extractor_key: "VKWallPost", entries: [] }),
    ).toStrictEqual({ kind: "collection" });
  });

  it("идущий и запланированный эфир — отказ, запись эфира — можно", () => {
    expect(
      linkInfo({ id: "x", is_live: true, live_status: "is_live" }),
    ).toStrictEqual({ kind: "live" });
    expect(linkInfo({ id: "x", live_status: "is_upcoming" })).toStrictEqual({
      kind: "live",
    });
    expect(linkInfo({ id: "x", live_status: "was_live" })).toMatchObject({
      kind: "single",
    });
  });

  it("длиннее суток — отказ", () => {
    expect(linkInfo({ id: "x", duration: 24 * 3600 + 1 })).toStrictEqual({
      kind: "too-long",
    });
  });

  it("пустой ответ Телеграма и мусор", () => {
    expect(linkInfo(null)).toStrictEqual({ kind: "empty" });
    expect(linkInfo("строка")).toStrictEqual({ kind: "unreadable" });
  });
});

describe(ytdlpProgress, () => {
  it("известный и оценочный размер", () => {
    expect(ytdlpProgress("[listen] 500 1000 NA")).toStrictEqual({
      downloaded: 500,
      fraction: 0.5,
    });
    expect(ytdlpProgress("[listen] 250 NA 1000.5")).toMatchObject({
      downloaded: 250,
    });
  });

  it("размер неизвестен — байты без доли; чужие строки — ничего", () => {
    expect(ytdlpProgress("[listen] 250 NA NA")).toStrictEqual({
      downloaded: 250,
      fraction: null,
    });
    expect(ytdlpProgress("[download] Destination: source.webm")).toBeNull();
    expect(ytdlpProgress("[listen] NA NA NA")).toBeNull();
  });
});

describe(ffmpegProgress, () => {
  it("секунды из микросекунд и конец", () => {
    expect(ffmpegProgress("out_time_us=26125000")).toBe(26.125);
    expect(ffmpegProgress("out_time_ms=1000000")).toBe(1);
    expect(ffmpegProgress("progress=end")).toBe("end");
    expect(ffmpegProgress("speed=2.94x")).toBeNull();
    expect(ffmpegProgress("out_time=00:00:00.026125")).toBeNull();
  });
});

describe(fileMeta, () => {
  it("теги mp3, длительность и вложенная обложка", () => {
    expect(
      fileMeta({
        streams: [
          { index: 0, codec_type: "audio", disposition: { attached_pic: 0 } },
          { index: 1, codec_type: "video", disposition: { attached_pic: 1 } },
        ],
        format: {
          duration: "5.000000",
          tags: {
            title: "Тестовый выпуск",
            artist: "Автор Теста",
            date: "2024-05-01",
          },
        },
      }),
    ).toStrictEqual({
      hasAudio: true,
      durationSec: 5,
      title: "Тестовый выпуск",
      author: "Автор Теста",
      publishedOn: "2024-05-01",
      coverStream: 1,
    });
  });

  it("теги в потоке и в верхнем регистре (ogg, mkv), album_artist вместо artist", () => {
    expect(
      fileMeta({
        streams: [
          {
            index: 0,
            codec_type: "audio",
            tags: { TITLE: "Из потока", ALBUM_ARTIST: "Подкаст" },
          },
        ],
        format: { duration: "N/A" },
      }),
    ).toMatchObject({
      title: "Из потока",
      author: "Подкаст",
      durationSec: null,
      coverStream: null,
    });
  });

  it("видео без звука", () => {
    expect(
      fileMeta({
        streams: [{ index: 0, codec_type: "video" }],
        format: { duration: "10" },
      }),
    ).toMatchObject({ hasAudio: false });
  });
});

describe(sourceRegion, () => {
  it("ютуб, российские площадки и прочее", () => {
    expect(sourceRegion("https://m.youtube.com/watch?v=x")).toBe("youtube");
    expect(sourceRegion("https://youtu.be/x")).toBe("youtube");
    expect(sourceRegion("https://vkvideo.ru/video-1_2")).toBe("ru");
    expect(sourceRegion("https://music.yandex.ru/album/1/track/2")).toBe("ru");
    expect(sourceRegion("https://podcastlab.mave.digital/ep-460")).toBe("ru");
    expect(sourceRegion("https://notyoutube.com/x")).toBe("other");
    expect(sourceRegion("не ссылка")).toBe("other");
  });
});

describe(networkChoice, () => {
  const listen = {
    proxy: { any: "http://any", youtube: "", ru: "socks5://ru" },
    cookies: { youtube: "/c/yt.txt", ru: "" },
  };

  it("частный прокси источника важнее общего, общий — запасной", () => {
    expect(networkChoice("https://rutube.ru/video/x/", listen)).toStrictEqual({
      proxy: "socks5://ru",
      cookies: "",
    });
    expect(networkChoice("https://youtu.be/x", listen)).toStrictEqual({
      proxy: "http://any",
      cookies: "/c/yt.txt",
    });
    expect(networkChoice("https://example.com/a.mp3", listen)).toStrictEqual({
      proxy: "http://any",
      cookies: "",
    });
  });
});
