/* eslint-disable @stylistic/max-len --
   строки stderr `yt-dlp` приводятся дословно: разрезанные, они перестали бы быть образцом */
import { describe, expect, it } from "vitest";

import { LISTEN_ERRORS, ytdlpFailure } from "./errors.ts";

// Тексты — настоящие строки `yt-dlp` (с префиксом `ERROR: [extractor] id:`), как они приходят
// в stderr. Проверяется порядок распознавания: общие слова вроде «Sign in» и «unavailable» не
// должны перехватывать частные случаи.

describe(ytdlpFailure, () => {
  it.each([
    [
      "ERROR: [youtube] jNQXAC9IVRw: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.",
      LISTEN_ERRORS.bot,
    ],
    [
      "ERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video",
      LISTEN_ERRORS.private,
    ],
    [
      "ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users.",
      LISTEN_ERRORS.login,
    ],
    [
      "ERROR: [youtube] abc: Join this channel to get access to members-only content like this video, and other exclusive perks.",
      LISTEN_ERRORS.paid,
    ],
    [
      "ERROR: [youtube] abc: This video requires payment to watch.",
      LISTEN_ERRORS.paid,
    ],
    [
      "ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader",
      LISTEN_ERRORS.missing,
    ],
    [
      "ERROR: [generic] Unable to download webpage: HTTP Error 404: Not Found (caused by <HTTPError 404: Not Found>)",
      LISTEN_ERRORS.missing,
    ],
    [
      "ERROR: Unsupported URL: https://example.com/some/page",
      LISTEN_ERRORS.unsupported,
    ],
    [
      "ERROR: [youtube] abc: The uploader has not made this video available in your country",
      LISTEN_ERRORS.geo,
    ],
    [
      "ERROR: [vk] 123: This video is geo restricted for your location",
      LISTEN_ERRORS.geo,
    ],
    [
      "ERROR: [youtube] abc: Video unavailable. This content isn’t available, try again later.",
      LISTEN_ERRORS.stalled,
    ],
    [
      "ERROR: [generic] Unable to download webpage: HTTP Error 403: Forbidden",
      LISTEN_ERRORS.generic,
    ],
    ["", LISTEN_ERRORS.generic],
    // Строки ниже — из прогона по источникам с прода и локально (`etc/listen-sources.md`).
    ["ERROR: [youtube] yZIXLfi8CZQ: Private video", LISTEN_ERRORS.private],
    ["ERROR: [vk] Access restricted", LISTEN_ERRORS.private],
    [
      "ERROR: [youtube] aaaaaaaaaaa: This video is unavailable",
      LISTEN_ERRORS.missing,
    ],
    [
      "ERROR: [youtube] Cr381pDsSsA: This video has been removed for violating YouTube's Terms of Service",
      LISTEN_ERRORS.missing,
    ],
    [
      "ERROR: [rutube] c8deb719b0f256db12819836f6dcb853: Unable to download options JSON: HTTP Error 404: Not Found (caused by <HTTPError 404: Not Found>)",
      LISTEN_ERRORS.missing,
    ],
    [
      "ERROR: [youtube] jfKfPfyJRdk: This live stream recording is not available.",
      LISTEN_ERRORS.missing,
    ],
    [
      "ERROR: [DRM] The requested site is known to use DRM protection. It will NOT be supported.",
      LISTEN_ERRORS.drm,
    ],
    [
      [
        "WARNING: [yandexmusic:track] 78236083: Failed to parse JSON: Expecting value in '': line 1 column 1 (char 0)",
        "ERROR: 'NoneType' object is not subscriptable",
      ].join("\n"),
      LISTEN_ERRORS.generic,
    ],
    [
      "ERROR: [youtube] NYFGCESmikA: Unable to download API page: HTTPSConnection(host='www.youtube.com', port=443): Read timed out",
      LISTEN_ERRORS.stalled,
    ],
  ])("%s", (stderr, expected) => {
    expect(ytdlpFailure(stderr)).toBe(expected);
  });

  it("причину берёт из ERROR, а не из предупреждений рядом", () => {
    const stderr = [
      "WARNING: [youtube] yZIXLfi8CZQ: Unable to download webpage: HTTP Error 429: Too Many Requests",
      "ERROR: [youtube] yZIXLfi8CZQ: Private video. Sign in if you've been granted access to this video",
    ].join("\n");
    expect(ytdlpFailure(stderr)).toBe(LISTEN_ERRORS.private);
  });

  it("защита DRM после редиректа со Spotify называет Spotify", () => {
    expect(
      ytdlpFailure(
        "ERROR: [DRM] The requested site is known to use DRM protection. It will NOT be supported.",
        "https://spotify.link/abc",
      ),
    ).toBe("Подкасты Spotify не поддерживаются — они защищены");
  });
});
