import { useSyncExternalStore } from "react";

/**
 * Указатель грубый и наведения нет — значит, экран трогают пальцем.
 *
 * Порог не по ширине: узкое окно на десктопе по-прежнему правят мышью, а планшет в ландшафте
 * шире `$bp-mobile`, но пальцем. Оформление в модулях идёт под `@media (hover: none)` — оно
 * шире на один редкий случай (сенсорный монитор с мышью), и это осознанно: там лишний шеврон
 * безобиден, а вот подмена поля кнопкой лишила бы правки по месту при живой клавиатуре.
 */
export function useCoarse(): boolean {
  return useSyncExternalStore(subscribe, coarse, always);
}

/**
 * Узкий экран — тот же порог, что у `$bp-mobile` в теме. В отличие от `useCoarse` спрашивает
 * не про палец, а про ширину: раскладка на 390px одинакова и с мышью, и с пальцем.
 */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribeNarrow, narrow, always);
}

const QUERY = "(hover: none) and (pointer: coarse)";
const NARROW_QUERY = "(max-width: 860px)";

let media: MediaQueryList | null = null;
let narrowMedia: MediaQueryList | null = null;

/**
 * Один `MediaQueryList` на приложение: хук стоит в каждой строке задачи, а React спрашивает
 * снимок по нескольку раз за рендер — создавать объект на каждый вызов значило бы дёргать
 * `matchMedia` сотни раз на длинном списке.
 *
 * Создаётся лениво, а не на загрузке модуля: юнит-тесты компонентов идут в Node, где `window`
 * нет вовсе, и обращение к нему на импорте роняло бы весь набор.
 */
function pointerMedia(): MediaQueryList {
  media ??= window.matchMedia(QUERY);
  return media;
}

function subscribe(onChange: () => void): () => void {
  const query = pointerMedia();
  query.addEventListener("change", onChange);
  return function stop() {
    query.removeEventListener("change", onChange);
  };
}

function coarse(): boolean {
  return pointerMedia().matches;
}

function widthMedia(): MediaQueryList {
  narrowMedia ??= window.matchMedia(NARROW_QUERY);
  return narrowMedia;
}

function subscribeNarrow(onChange: () => void): () => void {
  const query = widthMedia();
  query.addEventListener("change", onChange);
  return function stop() {
    query.removeEventListener("change", onChange);
  };
}

function narrow(): boolean {
  return widthMedia().matches;
}

/**
 * На сервере разметки нет вовсе — приложение целиком клиентское. Значение для серверного
 * снимка всё равно требуется контрактом хука: берём «указатель точный», это раскладка по
 * умолчанию.
 */
function always(): boolean {
  return false;
}
