// Общее у двух списков справочного материала: у контекста проекта и у контекста про
// владельца. Общее здесь ровно то, что и должно быть общим, — счёт и подписи: сколько это
// слов, как давно перечитано, как склонять число.
//
// Сами списки раздельны намеренно. У проекта есть гугл-таблицы, зеркало и отметка
// синхронизации; у владельца — только файлы, которые он приложил однажды. Один компонент
// с флагом «а это чей контекст» знал бы про обоих вызывающих, а это уже не переиспользование.

/** Что бэкенд соглашается читать. Он проверяет то же самое и отвечает понятной ошибкой. */
export const TEXT_KINDS = [".txt", ".md"];

/**
 * Знаки в слова. Русский текст — примерно шесть знаков на слово вместе с пробелом; слова
 * понятнее знаков, а точность здесь и не нужна: это порядок величины, а не счёт.
 */
export function words(chars: number): number {
  return Math.round(chars / 6);
}

/** «~6 400 слов» — объём материала в человеческих единицах. */
export function wordsLabel(chars: number): string {
  const n = words(chars);
  return `~${spaced(n)} ${plural(n, "слово", "слова", "слов")}`;
}

/** «3 часа назад» — давность последнего чтения таблицы. */
export function ago(at: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(at)) / 60_000);
  if (minutes < 1) {
    return "только что";
  }
  if (minutes < 60) {
    return `${String(minutes)} ${plural(minutes, "минуту", "минуты", "минут")} назад`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${String(hours)} ${plural(hours, "час", "часа", "часов")} назад`;
  }
  const days = Math.floor(hours / 24);
  if (days === 1) {
    return "вчера";
  }
  return `${String(days)} ${plural(days, "день", "дня", "дней")} назад`;
}

export function plural(
  n: number,
  one: string,
  few: string,
  many: string,
): string {
  const teens = n % 100;
  if (teens >= 11 && teens <= 14) {
    return many;
  }
  const last = n % 10;
  if (last === 1) {
    return one;
  }
  if (last >= 2 && last <= 4) {
    return few;
  }
  return many;
}

/** Разряды числа: пробел неразрывный, иначе «6 400» переносилось бы по разряду. */
export function spaced(n: number): string {
  return String(n).replace(THOUSANDS, " ");
}

/** Граница разряда: место между цифрами, после которого их остаётся кратное трём. */
const THOUSANDS = /\B(?=(\d{3})+(?!\d))/g;

/**
 * Только текстовые файлы из выбранного. Фильтр повторяет серверный не ради валидации, а
 * чтобы не гонять на сервер случайную картинку из той же папки: отказ по ней всё равно
 * придёт, только позже.
 */
export function textFiles(list: FileList | null): File[] {
  const all = Array.from(list ?? []);
  return all.filter((f) =>
    TEXT_KINDS.some((kind) => f.name.toLowerCase().endsWith(kind)),
  );
}
