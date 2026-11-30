import type { MentorRole } from "#src/domain/model.ts";
import { store } from "#src/server/db.ts";

// Выбор роли для отчёта. У наставника есть основной голос — им разбор приходит чаще всего,
// чтобы у наставника было узнаваемое лицо, а не случайный собеседник каждый вечер. Но не
// всегда: один и тот же день, рассказанный по-разному, читается по-разному, и это ценно.

/**
 * Доля отчётов, уходящих основной роли. Две трети: голос узнаётся, но не приедается.
 * Если основная роль не задана или выключена — выбор равновероятный, как было раньше.
 */
const PRIMARY_SHARE = 2 / 3;

/** `null` — писать некому: все роли выключены. Отчёт тогда уходит без разбора, но уходит. */
export async function pickRole(): Promise<MentorRole | null> {
  return chooseRole(await store.roles(), Math.random());
}

/**
 * Чистое ядро выбора: случайность приходит аргументом, поэтому правило проверяется тестом,
 * а не наблюдением за тем, что чаще выпадает.
 *
 * @param roll Равномерное число из `[0, 1)`.
 */
export function chooseRole(
  roles: readonly MentorRole[],
  roll: number,
): MentorRole | null {
  // Пустая плашка не задаёт голоса, поэтому такая роль для разбора бесполезна, даже включённая.
  const ready = roles.filter(
    (role) => role.enabled && role.persona.trim() !== "",
  );
  if (ready.length === 0) {
    return null;
  }

  const primary = ready.find((role) => role.primary);
  const rest = ready.filter((role) => !role.primary);
  // Когда готова только основная роль, доля не значит ничего: делить не с кем.
  if (primary !== undefined && (rest.length === 0 || roll < PRIMARY_SHARE)) {
    return primary;
  }

  const pool = primary === undefined ? ready : rest;
  // Остаток броска растягиваем обратно на весь отрезок — иначе при живой основной роли
  // хвост списка не выпадал бы никогда.
  const spread =
    primary === undefined ? roll : (roll - PRIMARY_SHARE) / (1 - PRIMARY_SHARE);
  const index = Math.min(pool.length - 1, Math.floor(spread * pool.length));
  return pool[index] ?? null;
}
