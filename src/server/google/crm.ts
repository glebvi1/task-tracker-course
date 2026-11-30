import type { Day } from "#src/domain/model.ts";
import { moscowDay } from "#src/domain/time.ts";
import { config } from "#src/server/config.ts";
import { type ContactInput, type ContactSync, store } from "#src/server/db.ts";
import { monthLength, monthNumber } from "#src/server/google/month.ts";
import { values } from "#src/server/google/sheets.ts";
import { err, errorText, ok, type Result } from "#src/server/result.ts";
import { birthdayProject } from "#src/server/seed.ts";

// CRM нетворкинга: гугл-таблица с людьми. Обязательный юзкейс один — дни рождения в утреннем
// отчёте, поэтому в базу переносим только то, что для него нужно: имя, ник, дату и короткую
// характеристику. Телефоны, теги и даты коммуникаций остаются в таблице — там их и правят.
//
// Колонки ищем по заголовкам, а не по индексу: вставленная посреди таблицы колонка не должна
// превращать телефоны в дни рождения.

/** Прочерк в ячейке — это «пусто», так заполнена вся таблица. */
const EMPTY = new Set(["", "-", "—", "–"]);

const NAME_HEADERS = ["имя фамилия", "имя", "фио", "контакт", "человек"];
const BIRTHDAY_HEADERS = ["день рождения", "дата рождения", "др", "днюха"];
const TELEGRAM_HEADERS = ["телеграм", "телега", "telegram", "тг", "ник"];
const NOTE_HEADERS = ["коротко", "заметка", "описание", "о человеке"];

/**
 * Сводит таблицу с зеркалом и заводит поздравления новым людям. Возвращает строку итога.
 *
 * Зеркало не перезаписывается целиком: только так «появился новый человек» отличается от
 * «прогон просто прошёл», а на этом различии держится вся регулярность поздравлений.
 */
export async function syncContacts(): Promise<Result<string>> {
  const { crmSheetId, crmSheetRange } = config.google;
  if (crmSheetId === "") {
    return err("CRM: не задан GOOGLE_CRM_SHEET_ID");
  }

  const table = await values(crmSheetId, crmSheetRange);
  if (!table.ok) {
    return table;
  }
  const header = table.value.at(0);
  if (header === undefined) {
    return err("CRM: таблица пуста — нет даже строки заголовков");
  }
  const body = table.value.slice(1);

  const name = columnOf(header, NAME_HEADERS);
  if (name === null) {
    return err("CRM: не найдена колонка с именем");
  }
  const birthday = columnOf(header, BIRTHDAY_HEADERS);
  const telegram = columnOf(header, TELEGRAM_HEADERS);
  const note = columnOf(header, NOTE_HEADERS);

  const contacts: ContactInput[] = [];
  const seen = new Set<string>();
  for (const row of body) {
    const who = clean(row[name] ?? "");
    // Строка без имени — это разделитель или остаток форматирования, а не человек.
    if (who === "") {
      continue;
    }
    const nick = parseTelegram(cell(row, telegram));
    const keys = contactKeys({ name: who, telegram: nick });
    // Две строки с одним ключом — задвоение в таблице. Берём первую: апсерт по ключу иначе
    // отработал бы дважды подряд и вторая строка молча затёрла бы первую.
    if (seen.has(keys.key)) {
      continue;
    }
    seen.add(keys.key);
    contacts.push({
      ...keys,
      name: who,
      telegram: nick,
      birthday: parseBirthday(cell(row, birthday)),
      note: clean(cell(row, note)),
    });
  }

  let synced: ContactSync;
  try {
    synced = await store.upsertContacts(contacts);
  } catch (e: unknown) {
    return err(`CRM: запись в базу не удалась: ${errorText(e)}`);
  }

  const rules = await birthdayRules(synced, moscowDay());
  return ok(
    `CRM: ${String(synced.total)} контактов, новых ${String(synced.added.length)}` +
      `, поздравлений заведено ${String(rules)}`,
  );
}

/**
 * Устойчивые ключи человека. Ник в Телеграме уникален глобально и переживает правку имени,
 * поэтому он предпочтителен; без ника опираемся на нормализованное имя.
 *
 * Запасной ключ по имени нужен ровно для одного случая: у человека ПОЯВИЛСЯ ник, и
 * предпочтительный ключ сменился. Без второго ключа он выглядел бы новым и получил бы второе
 * поздравление.
 */
export function contactKeys(contact: { name: string; telegram: string }): {
  key: string;
  fallbackKey: string;
} {
  const fallbackKey = `name:${normalized(contact.name)}`;
  const nick = contact.telegram.trim().replace(/^@/u, "").toLowerCase();
  // Ссылка-приглашение по номеру (`t.me/+7953…`) ником не является — она не переживает
  // перевыпуск, и ключом ей быть нельзя.
  const usable = nick !== "" && !nick.startsWith("+") && !nick.includes("/");
  return { key: usable ? `tg:${nick}` : fallbackKey, fallbackKey };
}

/**
 * Сводит поздравления с зеркалом: переносит правила за сменившимися ключами, гасит
 * исчезнувших и заводит недостающие. Возвращает, сколько правил завёл или воскресил.
 *
 * Условие «правила ещё нет ИЛИ оно выключено», а не «человек новый». Разница вылезла на
 * живых данных: дату рождения в таблицу часто вписывают не сразу, а через неделю после
 * самого человека, — и по прежнему условию такой контакт не получал поздравления никогда,
 * потому что новым он уже не считался. Вторая половина условия — про вернувшихся: их
 * правило погашено `retireRules`, и без неё оно осталось бы выключенным навсегда.
 *
 * Уже закрытые вхождения при этом не трогаются: это история сделанного, а не расписание.
 */
async function birthdayRules(synced: ContactSync, today: Day): Promise<number> {
  // Порядок важен. Сначала переезд правил за сменившимися ключами: иначе человек, у которого
  // появился ник, выглядел бы как «правила на этот ключ нет» и получил бы ВТОРОЕ поздравление.
  for (const moved of synced.rekeyed) {
    await store.renameRecurrenceOrigin(
      originOf(moved.from),
      originOf(moved.to),
    );
  }
  await retireRules(synced.removed, today);

  const [contacts, rules] = await Promise.all([
    store.contacts(),
    store.recurrences(),
  ]);
  // Живым считается только ВКЛЮЧЁННОЕ правило: выключенное осталось от исчезавшего человека,
  // и раз он снова в таблице — его надо воскресить, а не пройти мимо.
  const live = new Set(
    rules.filter((rule) => rule.enabled).map((rule) => rule.origin),
  );

  // Деструктурируем и сужаем: дальше `birthday` уже точно строка, и проверять её внутри
  // цикла второй раз не нужно.
  const celebrated = contacts.flatMap(function withDate(contact) {
    const { birthday } = contact;
    if (birthday === null || live.has(originOf(contact.key))) {
      return [];
    }
    return [{ ...contact, birthday }];
  });
  if (celebrated.length === 0) {
    return 0;
  }

  // Проект создаётся лениво и только когда поздравлять действительно кого-то: пустой
  // служебный проект в списке был бы шумом.
  const project = await birthdayProject();
  for (const contact of celebrated) {
    // Апсерт по `origin` заодно снимает `enabled = FALSE` с воскрешаемого правила.
    await store.saveRecurrenceByOrigin(originOf(contact.key), {
      projectId: project,
      title: congratulation(contact.name, contact.telegram),
      freq: "yearly",
      startsOn: nextBirthday(contact.birthday, today),
      landsAs: "remind",
    });
  }
  return celebrated.length;
}

/** Человек исчез из таблицы — правило гасим, но историю сделанных поздравлений не трогаем. */
async function retireRules(
  removed: readonly string[],
  today: Day,
): Promise<void> {
  if (removed.length === 0) {
    return;
  }
  const origins = new Set(removed.map(originOf));
  const rules = (await store.recurrences()).filter(
    (rule) => rule.origin !== null && origins.has(rule.origin),
  );
  for (const rule of rules) {
    await store.updateRecurrence(rule.id, { enabled: false });
    await store.dropFutureOccurrences(rule.id, today);
  }
}

function originOf(contactKey: string): string {
  return `contact:${contactKey}:birthday`;
}

/** Ник в заголовке — чтобы из напоминания можно было сразу ткнуть в человека. */
function congratulation(name: string, telegram: string): string {
  const nick = telegram.trim();
  return nick === "" ? `Поздравить ${name}` : `Поздравить ${name} (${nick})`;
}

/**
 * Ближайший день рождения по `MM-DD`: в этом году, если он ещё не прошёл, иначе в следующем.
 * Сегодняшний считается ближайшим — поздравлять в день, а не через год.
 */
export function nextBirthday(monthDay: string, today: Day): Day {
  const year = Number(today.slice(0, 4));
  const thisYear = `${String(year)}-${monthDay}`;
  if (thisYear >= today) {
    return thisYear;
  }
  return `${String(year + 1)}-${monthDay}`;
}

/**
 * День рождения в вид `MM-DD` — год для напоминания не нужен и в таблице чаще всего не записан.
 * Понимает и словесную запись («13 мая»), и числовую («13.05», «13.05.1990», «1990-05-13»):
 * колонку заполняет человек, и единого формата в ней не бывает.
 */
export function parseBirthday(raw: string): string | null {
  const text = raw.trim();
  if (EMPTY.has(text)) {
    return null;
  }

  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(text);
  if (iso) {
    const [, , month, day] = iso;
    return monthDay(Number(month), Number(day));
  }

  // Год, если он есть, отбрасываем — сверка идёт по месяцу и числу.
  const numeric =
    /^(\d{1,2})\s*[./-]\s*(\d{1,2})(?:\s*[./-]\s*\d{2,4})?$/u.exec(text);
  if (numeric) {
    const [, day, month] = numeric;
    return monthDay(Number(month), Number(day));
  }

  const worded = /^(\d{1,2})\s+([а-яё]+\.?)/iu.exec(text);
  if (worded) {
    const [, day, word] = worded;
    const month = monthNumber(word);
    return month === null ? null : monthDay(month, Number(day));
  }

  return null;
}

/**
 * Ник в виде `@ник` — именно так его пишут в отчёте, чтобы по нему можно было ткнуть. В таблице
 * лежит ссылка `https://t.me/ник`, но встречается и голый ник, и запись с собакой.
 */
export function parseTelegram(raw: string): string {
  const text = raw.trim();
  if (EMPTY.has(text)) {
    return "";
  }

  const link = /(?:t\.me|telegram\.me|telegram\.dog)\/@?(\+?[\w.]+)/iu.exec(
    text,
  );
  if (link) {
    const [, path] = link;
    // `t.me/+7953…` — приглашение по номеру телефона, ника в нём нет. Отдаём ссылку целиком:
    // по ней в отчёте можно ткнуть, а «@+7953…» не значит ничего.
    return path.startsWith("+") ? text : `@${path}`;
  }

  const bare = /^@?([\w.]+)$/u.exec(text);
  if (bare) {
    const [, nick] = bare;
    return `@${nick}`;
  }

  // Не ник и не ссылка (например, «нет телеграма») — лучше пусто, чем мусор с собакой.
  return "";
}

/** Индекс колонки по заголовку. `null` — колонки нет, её содержимое просто не переносим. */
function columnOf(
  header: readonly string[],
  names: readonly string[],
): number | null {
  const index = header.findIndex(function matches(cellValue) {
    return names.includes(normalized(cellValue));
  });
  return index === -1 ? null : index;
}

function normalized(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replaceAll("ё", "е")
    .replaceAll(/\s+/gu, " ");
}

function cell(row: readonly string[], column: number | null): string {
  return column === null ? "" : (row[column] ?? "");
}

function clean(raw: string): string {
  const text = raw.trim();
  return EMPTY.has(text) ? "" : text;
}

function monthDay(month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > monthLength(month)) {
    return null;
  }
  return `${pad(month)}-${pad(day)}`;
}

function pad(x: number): string {
  return String(x).padStart(2, "0");
}
