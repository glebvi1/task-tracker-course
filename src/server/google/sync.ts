import { contextFromSheet } from "#src/server/context/ingest.ts";
import { store } from "#src/server/db.ts";
import { googleConfigured } from "#src/server/google/auth.ts";
import { syncContacts } from "#src/server/google/crm.ts";
import { err, errorText, ok, type Result } from "#src/server/result.ts";

// Источники независимы: отказ CRM не должен мешать обновлению контекста проектов.
//
// Финансы здесь не тянем: в базу они не кладутся, читать их незачем, пока никто не спросил.

/** Тянет внешние источники и возвращает строки-итоги. Не бросает: прогон по расписанию. */
export async function syncAll(): Promise<string[]> {
  if (!googleConfigured()) {
    return ["google: ключ не задан, синхронизация пропущена"];
  }

  const [contacts, sheets] = await Promise.all([
    guarded(syncContacts()),
    guarded(syncContextSheets()),
  ]);

  return [
    // CRM сама складывает свой итог: она считает не только контакты, но и заведённые
    // поздравления, и одной цифрой это уже не выражается.
    contacts.ok ? contacts.value : `CRM: ${contacts.error}`,
    line("контекст проектов", sheets, "таблиц перечитано"),
  ];
}

/**
 * Перечитывает подключённые к проектам таблицы. Отказ по одной — строка в логе, а старый
 * текст остаётся: устаревший контекст полезнее пустого.
 */
async function syncContextSheets(): Promise<Result<number>> {
  const sheets = await store.sheetContexts();
  let done = 0;
  for (const sheet of sheets) {
    const fresh = await contextFromSheet(sheet.sourceUrl);
    if (!fresh.ok) {
      console.warn(`контекст проектов: ${fresh.error}`);
      continue;
    }
    await store.updateContextText(sheet.id, fresh.value.text);
    done += 1;
  }
  return ok(done);
}

/** Отказ источника — это строка в логе, а не падение прогона: второй источник ещё впереди. */
async function guarded<T>(run: Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await run;
  } catch (e: unknown) {
    return err(errorText(e));
  }
}

function line(source: string, result: Result<number>, unit: string): string {
  return result.ok
    ? `${source}: ${String(result.value)} ${unit}`
    : `${source}: ошибка — ${result.error}`;
}
