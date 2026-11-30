import * as v from "valibot";

import { googleJson } from "#src/server/google/auth.ts";
import { err, ok, type Result } from "#src/server/result.ts";

// Тонкий клиент Sheets API v4: две операции, которые нужны трекеру, — прочитать прямоугольник
// значений и узнать название файла (в нём записан год финансовой таблицы).
//
// Значения читаются как отображаемый текст (`FORMATTED_VALUE` по умолчанию): в таблицах Глеба
// суммы записаны с валютой и разделителями (`р.150 000`), и именно эту запись разбирает
// `finance.ts`. Сырое число вместо неё потеряло бы форматирование, но не дало бы ничего нового.

const API_ROOT = "https://sheets.googleapis.com/v4/spreadsheets";

/**
 * Значения по диапазону в A1-нотации. Имя листа без прямоугольника (`Лист1`) читает лист
 * целиком — так и надо в большинстве мест. Строки выровнены по самой длинной:
 * Google обрезает хвостовые пустые ячейки, из-за чего строка «еда, 54 ₽, пусто, пусто» приходит
 * короче соседней — и разбор по колонкам молча съезжал бы.
 */
export async function values(
  spreadsheetId: string,
  range: string,
): Promise<Result<string[][]>> {
  const url = `${API_ROOT}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`;
  const reply = await googleJson(url, `таблица ${range}`);
  if (!reply.ok) {
    return reply;
  }

  const parsed = v.safeParse(ValuesSchema, reply.value);
  if (!parsed.success) {
    return err(`таблица ${range}: непонятный ответ Sheets API`);
  }

  const rows = (parsed.output.values ?? []).map(function texts(row) {
    return row.map(cellText);
  });
  const width = rows.reduce(function widest(max, row) {
    return Math.max(max, row.length);
  }, 0);
  const padded = rows.map(function pad(row) {
    return row.length === width
      ? row
      : [...row, ...Array<string>(width - row.length).fill("")];
  });
  return ok(padded);
}

/** Название файла таблицы. Для финансов это единственный источник года («Финансы, 2026г»). */
export async function sheetTitle(
  spreadsheetId: string,
): Promise<Result<string>> {
  const url = `${API_ROOT}/${encodeURIComponent(spreadsheetId)}?fields=properties.title`;
  const reply = await googleJson(url, "название таблицы");
  if (!reply.ok) {
    return reply;
  }

  const parsed = v.safeParse(TitleSchema, reply.value);
  if (!parsed.success) {
    return err("название таблицы: непонятный ответ Sheets API");
  }
  return ok(parsed.output.properties.title);
}

/**
 * Диапазон в A1-нотации. Имя листа всегда в одинарных кавычках: без них лист с пробелом или
 * двоеточием («Темка: Репетство») разбирается как что угодно, только не как имя листа.
 */
export function a1Range(sheet: string, span: string): string {
  return `${quoted(sheet)}!${span}`;
}

/**
 * Весь лист целиком — имя без прямоугольника. Sheets отдаёт по такому диапазону всю занятую
 * область, сколько бы в ней ни было строк и колонок. Прямоугольник вида `A1:Z2000` пришлось
 * бы угадывать, и всё, что не влезло, пропадало бы молча.
 */
export function sheetRange(sheet: string): string {
  return quoted(sheet);
}

/** Имя листа всегда в кавычках: без них лист с пробелом или двоеточием разбирается неверно. */
function quoted(sheet: string): string {
  return `'${sheet.replaceAll("'", "''")}'`;
}

/**
 * Идентификатор таблицы из ссылки `https://docs.google.com/spreadsheets/d/<id>/edit#gid=0`.
 * Принимает и голый идентификатор: человек копирует то одно, то другое.
 */
export function spreadsheetIdOf(url: string): string | null {
  const text = url.trim();
  const link = /\/spreadsheets\/d\/([\w-]{20,})/u.exec(text);
  if (link) {
    const [, id] = link;
    return id;
  }
  return /^[\w-]{20,}$/u.test(text) ? text : null;
}

/** Номер листа из хвоста `#gid=…`, если он в ссылке есть. */
export function sheetGidOf(url: string): number | null {
  const match = /[#&?]gid=(\d+)/u.exec(url);
  if (!match) {
    return null;
  }
  const [, gid] = match;
  return Number(gid);
}

/** Листы таблицы: по ним `#gid=` из ссылки превращается в имя листа для A1-диапазона. */
export async function sheetTabs(
  spreadsheetId: string,
): Promise<Result<{ title: string; sheetId: number }[]>> {
  const url = `${API_ROOT}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(title,sheetId)`;
  const reply = await googleJson(url, "листы таблицы");
  if (!reply.ok) {
    return reply;
  }

  const parsed = v.safeParse(TabsSchema, reply.value);
  if (!parsed.success) {
    return err("листы таблицы: непонятный ответ Sheets API");
  }
  return ok(parsed.output.sheets.map((s) => s.properties));
}

const TabsSchema = v.object({
  sheets: v.array(
    v.object({
      properties: v.object({ title: v.string(), sheetId: v.number() }),
    }),
  ),
});

const ValuesSchema = v.object({
  values: v.optional(v.array(v.array(v.unknown()))),
});

const TitleSchema = v.object({
  properties: v.object({ title: v.string() }),
});

/**
 * Ячейка как текст. Пустая ячейка внутри строки приходит пустой строкой, но при других режимах
 * чтения в ней может оказаться число или булево — приводим, вместо того чтобы падать.
 */
function cellText(cell: unknown): string {
  if (typeof cell === "string") {
    return cell;
  }
  if (typeof cell === "number" || typeof cell === "boolean") {
    return String(cell);
  }
  return "";
}
