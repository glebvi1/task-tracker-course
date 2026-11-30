import { config } from "#src/server/config.ts";
import { monthNumber } from "#src/server/google/month.ts";
import { a1Range, sheetTitle, values } from "#src/server/google/sheets.ts";
import { err, ok, type Result } from "#src/server/result.ts";

// Финансы: по таблице на год, внутри — лист «Деньги». Это не плоский журнал, а помесячные
// блоки по горизонтали: месяц подписан над блоком, внутри блока расходы и доходы, у каждого
// пара колонок «сумма/категория», между месяцами колонка-разделитель.
//
//   Январь  ·      ·       ·         ·  Февраль ...
//   Расходы ·      · Доходы·         ·  Расходы ...
//   Сумма   ·Катег.· Сумма ·Категория·  Сумма   ...
//   р.54    ·Еда   · р.150 000 ·ЗП   ·  р.178   ...
//
// Юзкейсов в ФЗ пока нет («доступ нужен, чтобы система видела данные»), поэтому в базу ничего
// не кладём: транзакции читаются по требованию, а ментору достаётся короткая сводка за месяц.
// Хранить копию таблицы, которой никто не пользуется, — заводить второй источник правды даром.

const MONEY_SHEET = "Деньги";

/** С запасом: в листе около сотни строк, но их дописывают весь год. */
const MONEY_SPAN = "A1:CZ1000";

/** Заголовки занимают три строки: месяц, вид, «сумма/категория». Дальше — записи. */
const FIRST_DATA_ROW = 3;

export interface Transaction {
  readonly year: number;
  readonly month: number;
  readonly kind: "expense" | "income";
  readonly amount: number;
  readonly category: string;
}

/** Все транзакции из всех настроенных таблиц. Год берётся из названия файла таблицы. */
export async function transactions(): Promise<Result<Transaction[]>> {
  const ids = config.google.financeSheetIds;
  if (ids.length === 0) {
    return err("финансы: не задан GOOGLE_FINANCE_SHEET_IDS");
  }

  const all: Transaction[] = [];
  for (const id of ids) {
    const title = await sheetTitle(id);
    if (!title.ok) {
      return title;
    }
    const year = yearOf(title.value);
    if (year === null) {
      return err(`финансы: в названии «${title.value}» нет года`);
    }

    const rows = await values(id, a1Range(MONEY_SHEET, MONEY_SPAN));
    if (!rows.ok) {
      return rows;
    }
    all.push(...parseMoneySheet(rows.value, year));
  }
  return ok(all);
}

/**
 * Сводка за месяц для промпта ментора: две цифры и на что ушло больше всего. Полный список
 * транзакций в промпт не влезает и не нужен — разбор дня опирается на порядок величин.
 */
export async function financeSummary(
  year: number,
  month: number,
): Promise<Result<string>> {
  const all = await transactions();
  if (!all.ok) {
    return all;
  }
  return ok(summaryOf(all.value, year, month));
}

/**
 * Разбор листа «Деньги». Блоки ищем по названиям месяцев в первой строке, а не по счёту
 * колонок: вставленный столбец сдвинул бы всю раскладку, а подписи останутся на месте.
 */
export function parseMoneySheet(
  rows: readonly (readonly string[])[],
  year: number,
): Transaction[] {
  const months = rows.at(0);
  const kinds = rows.at(1);
  if (months === undefined || kinds === undefined) {
    return [];
  }

  const found: Transaction[] = [];
  for (const block of blocks(months)) {
    for (let column = block.from; column < block.to; column++) {
      const kind = kindOf(kinds[column] ?? "");
      if (kind === null) {
        continue;
      }
      // Подпись вида стоит над колонкой суммы, категория — в соседней справа.
      const category = column + 1;
      for (const row of rows.slice(FIRST_DATA_ROW)) {
        const amount = parseAmount(row[column] ?? "");
        if (amount === null) {
          continue;
        }
        found.push({
          year,
          month: block.month,
          kind,
          amount,
          category: (row[category] ?? "").trim(),
        });
      }
    }
  }
  return found;
}

/** «р.150 000» → 150000. Понимает и голое число: в таблице за 2025 год суммы без валюты. */
export function parseAmount(raw: string): number | null {
  const cleaned = raw
    .trim()
    .replace(/^р\.?/iu, "")
    .replaceAll(/руб\.?/giu, "")
    .replaceAll("₽", "")
    // Разделитель тысяч — пробел, и в выгрузке он бывает неразрывным.
    .replaceAll(/[\s\u00A0\u202F\u2009]/gu, "");
  if (!/^-?\d+(?:[.,]\d{1,2})?$/u.test(cleaned)) {
    return null;
  }
  return Number(cleaned.replace(",", "."));
}

/** «Январь» → 1. Подпись блока пишет человек, поэтому падеж и регистр не фиксированы. */
export function parseMonth(raw: string): number | null {
  return monthNumber(raw);
}

interface Block {
  readonly month: number;
  readonly from: number;
  /** Колонка, с которой начинается следующий месяц (или конец строки). */
  readonly to: number;
}

function blocks(months: readonly string[]): Block[] {
  const starts: { month: number; from: number }[] = [];
  for (const [column, name] of months.entries()) {
    const month = parseMonth(name);
    if (month !== null) {
      starts.push({ month, from: column });
    }
  }
  return starts.map(function bounded(start, index) {
    return { ...start, to: starts[index + 1]?.from ?? months.length };
  });
}

function kindOf(label: string): Transaction["kind"] | null {
  const text = label.trim().toLowerCase();
  if (text.startsWith("расход")) {
    return "expense";
  }
  if (text.startsWith("доход")) {
    return "income";
  }
  return null;
}

/** Год из названия таблицы: «Финансы, 2026г» → 2026. */
function yearOf(title: string): number | null {
  const match = /(20\d{2})/u.exec(title);
  if (!match) {
    return null;
  }
  const [, year] = match;
  return Number(year);
}

/** Сколько крупнейших статей расхода показывать ментору. */
const TOP_CATEGORIES = 5;

function summaryOf(
  all: readonly Transaction[],
  year: number,
  month: number,
): string {
  const slice = all.filter(function ofMonth(t) {
    return t.year === year && t.month === month;
  });
  if (slice.length === 0) {
    return "данных за этот месяц в таблице нет";
  }

  let income = 0;
  let expense = 0;
  const byCategory = new Map<string, number>();
  for (const t of slice) {
    if (t.kind === "income") {
      income += t.amount;
      continue;
    }
    expense += t.amount;
    const category = t.category === "" ? "без категории" : t.category;
    byCategory.set(category, (byCategory.get(category) ?? 0) + t.amount);
  }

  const top = [...byCategory.entries()]
    .sort(function bigger(a, b) {
      return b[1] - a[1];
    })
    .slice(0, TOP_CATEGORIES)
    .map(function line([category, amount]) {
      return `${category} ${money(amount)}`;
    });

  const head = `доходы ${money(income)} ₽, расходы ${money(expense)} ₽`;
  return top.length === 0
    ? head
    : `${head}; крупнейшие статьи: ${top.join(", ")}`;
}

function money(x: number): string {
  return Math.round(x)
    .toString()
    .replaceAll(/\B(?=(?:\d{3})+(?!\d))/gu, " ");
}

export const onlyForTesting = { summaryOf };
