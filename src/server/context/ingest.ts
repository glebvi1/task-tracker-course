import { robotEmail } from "#src/server/google/auth.ts";
import {
  sheetGidOf,
  sheetTabs,
  sheetTitle,
  sheetRange,
  spreadsheetIdOf,
  values,
} from "#src/server/google/sheets.ts";
import { err, ok, type Result } from "#src/server/result.ts";

// Приём справочного материала в контекст проекта: файл с диска и гугл-таблица по ссылке.
// Оба пути приводят к одному — к тексту, который потом уходит в промпт ментора.
//
// Таблица материализуется в текст СРАЗУ, при подключении, и потом перечитывается суточной
// синхронизацией. Ходить в Sheets в момент сборки отчёта нельзя: отказ Google молча обрезал
// бы разбор, а сам поход стоит секунд внутри пути, который должен быть быстрым.

/** Разрешение решает расширение, а не mimetype: браузеры шлют `.md` как octet-stream. */
export const ALLOWED_EXTENSIONS = [".txt", ".md"] as const;

/** Годится ли файл по имени. Проверяется до чтения тела — чтобы не тащить в память лишнее. */
export function allowedFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Байты файла → текст контекста. Не-UTF-8 отвергаем: молча испорченный текст хуже отказа. */
export function contextFromFile(
  bytes: Uint8Array,
  filename: string,
): Result<{ name: string; text: string }> {
  if (!allowedFile(filename)) {
    return err(`в контекст кладём только ${ALLOWED_EXTENSIONS.join(" и ")}`);
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return err("файл не в UTF-8 — пересохраните его в этой кодировке");
  }

  return ok({ name: filename, text: normalize(text) });
}

/** Ссылка на таблицу → готовый текст контекста. Первый лист, если в ссылке нет `#gid=`. */
export async function contextFromSheet(
  url: string,
): Promise<Result<{ name: string; sourceUrl: string; text: string }>> {
  const id = spreadsheetIdOf(url);
  if (id === null) {
    return err("это не похоже на ссылку на таблицу Google");
  }

  const tabs = await sheetTabs(id);
  if (!tabs.ok) {
    return err(await accessHint(tabs.error));
  }
  const gid = sheetGidOf(url);
  const tab =
    (gid === null ? undefined : tabs.value.find((t) => t.sheetId === gid)) ??
    tabs.value.at(0);
  if (tab === undefined) {
    return err("в таблице нет ни одного листа");
  }

  // Лист целиком, без прямоугольника: диапазон вида `A1:Z2000` молча отрезал бы всё, что
  // ниже двухтысячной строки и правее колонки Z, — и человек об этом нигде не узнал бы.
  const rows = await values(id, sheetRange(tab.title));
  if (!rows.ok) {
    return err(await accessHint(rows.error));
  }
  const title = await sheetTitle(id);

  return ok({
    name: title.ok ? `${title.value} · ${tab.title}` : tab.title,
    sourceUrl: url.trim(),
    text: tableText(rows.value),
  });
}

/**
 * Таблица как текст. Ячейки склеиваются ` · `, полностью пустые строки выбрасываются: они
 * несут форматирование, а не смысл, и в промпте были бы чистым шумом.
 */
export function tableText(rows: readonly (readonly string[])[]): string {
  const lines = rows
    .map((row) =>
      row
        .map((cell) => cell.trim())
        .join(" · ")
        .trim(),
    )
    .filter((line) => line.replaceAll("·", "").trim() !== "");
  return lines.join("\n");
}

/**
 * Отказ Google почти всегда означает одно: таблица не открыта роботу. Скоуп `readonly`
 * ограничивает, ЧТО робот умеет, а не к чему у него есть доступ, — поэтому в ошибке должна
 * стоять почта, на которую нужно дать доступ, иначе человеку нечего с ней делать.
 */
async function accessHint(reason: string): Promise<string> {
  const email = await robotEmail();
  if (!email.ok) {
    return reason;
  }
  return `${reason}. Похоже, таблица не открыта роботу — дайте доступ на чтение ${email.value} и повторите`;
}

/** Метка порядка байтов в начале файла. Записана кодом: сам символ невидим в исходнике. */
const BOM = "﻿";

function normalize(text: string): string {
  // BOM и CRLF приходят из Windows-редакторов и в промпте выглядят мусором. Ничего, кроме
  // них, не трогаем: материал уходит в промпт целиком, каким его и приложили.
  const withoutBom = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  return withoutBom.replaceAll("\r\n", "\n");
}
