import { describe, expect, it } from "vitest";

import {
  bytesLabel,
  clock,
  LINK_MESSAGES,
  linkVerdict,
  spanLabel,
} from "#src/domain/listen.ts";

// Разбор ссылки обязан совпадать на устройстве и на сервере: по ключу из него сервер узнаёт дубль
// ещё до обработки, а устройство — показывает ошибку без сети. Поэтому проверяем именно ключи.

describe(linkVerdict, () => {
  it("rejects addresses inside the server network", () => {
    for (const url of [
      "http://localhost/a.mp3",
      "http://127.0.0.1:3100/api",
      "http://10.0.0.5/x",
      "http://172.18.0.2/x",
      "http://192.168.1.1/x",
      "http://169.254.169.254/latest",
      "http://[::1]/x",
    ]) {
      expect(linkVerdict(url).kind).toBe("invalid");
    }
    expect(linkVerdict("http://8.8.8.8/a.mp3").kind).toBe("single");
  });

  const video = {
    kind: "single",
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    key: "youtube:dQw4w9WgXcQ",
  };

  it("youtu.be и watch?v= дают один и тот же ключ", () => {
    expect(linkVerdict("https://youtu.be/dQw4w9WgXcQ")).toStrictEqual(video);
    expect(
      linkVerdict("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
    ).toStrictEqual(video);
  });

  it("плейлист и таймкод в ссылке на видео отбрасываются", () => {
    expect(
      linkVerdict(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG&t=42s",
      ),
    ).toStrictEqual(video);
    expect(linkVerdict("https://youtu.be/dQw4w9WgXcQ?t=42")).toStrictEqual(
      video,
    );
  });

  it("shorts, m.youtube.com и ссылка без схемы — то же видео", () => {
    expect(
      linkVerdict("https://www.youtube.com/shorts/dQw4w9WgXcQ"),
    ).toStrictEqual(video);
    expect(
      linkVerdict("https://m.youtube.com/watch?v=dQw4w9WgXcQ"),
    ).toStrictEqual(video);
    expect(linkVerdict("  youtu.be/dQw4w9WgXcQ  ")).toStrictEqual(video);
  });

  it("плейлист, канал и страница автора YouTube — коллекция", () => {
    for (const raw of [
      "https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG",
      "https://www.youtube.com/@veritasium",
      "https://www.youtube.com/channel/UCHnyfMqiRRG1u-2MsSQLbXA",
      "https://www.youtube.com/",
    ]) {
      expect(linkVerdict(raw)).toStrictEqual({ kind: "collection" });
    }
  });

  it("спотифай — отдельный отказ", () => {
    expect(
      linkVerdict("https://open.spotify.com/episode/4rOoJ6Egrf8K2IrywzwOMk"),
    ).toStrictEqual({ kind: "spotify" });
  });

  it("не ссылка — invalid", () => {
    for (const raw of [
      "",
      "просто текст",
      "localhost",
      "ftp://example.com/file.mp3",
    ]) {
      expect(linkVerdict(raw)).toStrictEqual({ kind: "invalid" });
    }
  });

  it("рутуб: видео с ключом, канал — коллекция", () => {
    expect(
      linkVerdict(
        "https://rutube.ru/video/c6cc4d620b1d4338901770a44b3e82f4/?r=wd",
      ),
    ).toStrictEqual({
      kind: "single",
      url: "https://rutube.ru/video/c6cc4d620b1d4338901770a44b3e82f4/",
      key: "rutube:c6cc4d620b1d4338901770a44b3e82f4",
    });
    expect(linkVerdict("https://rutube.ru/channel/23704195/")).toStrictEqual({
      kind: "collection",
    });
  });

  it("подкасты Apple: выпуск — по параметру `i`, без него — сам подкаст", () => {
    const podcast =
      "https://podcasts.apple.com/ru/podcast/some-show/id1234567890";
    expect(linkVerdict(podcast)).toStrictEqual({ kind: "collection" });
    expect(linkVerdict(`${podcast}?i=1000650000000`)).toStrictEqual({
      kind: "single",
      url: `${podcast}?i=1000650000000`,
      key: null,
    });
  });

  it("прочие сайты пробуются без ключа", () => {
    expect(
      linkVerdict("https://example.com/podcast/episode-1.mp3"),
    ).toStrictEqual({
      kind: "single",
      url: "https://example.com/podcast/episode-1.mp3",
      key: null,
    });
  });

  it("у каждого отказа есть человеческий текст", () => {
    expect(LINK_MESSAGES.collection).toBe(
      "Нужна ссылка на одно видео или выпуск",
    );
  });
});

describe(clock, () => {
  it("минуты и часы", () => {
    expect(clock(651)).toBe("10:51");
    expect(clock(4350)).toBe("1:12:30");
    expect(clock(5)).toBe("0:05");
  });

  it("дробные и отрицательные секунды не ломают вид", () => {
    expect(clock(59.9)).toBe("0:59");
    expect(clock(-3)).toBe("0:00");
  });
});

describe(spanLabel, () => {
  it("часы и минуты словами", () => {
    expect(spanLabel(4320)).toBe("1 ч 12 мин");
    expect(spanLabel(2040)).toBe("34 мин");
    expect(spanLabel(3600)).toBe("1 ч");
    expect(spanLabel(20)).toBe("меньше минуты");
  });
});

describe(bytesLabel, () => {
  it("мегабайты и гигабайты с десятичной запятой", () => {
    expect(bytesLabel(820 * 1024 * 1024)).toBe("820 МБ");
    expect(bytesLabel(3.4 * 1024 * 1024 * 1024)).toBe("3,4 ГБ");
    expect(bytesLabel(5 * 1024 * 1024)).toBe("5,0 МБ");
    expect(bytesLabel(0)).toBe("0 МБ");
  });
});
