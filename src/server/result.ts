// Размеченный результат для операций, которые ходят наружу (LLM, Deepgram, Телеграм, Google).
// Сеть отказывает штатно, а не исключительно, поэтому отказ возвращается значением: вызывающий
// обязан его разобрать, и `try/catch` не растекается по бизнес-логике.

export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

export interface Err {
  readonly ok: false;
  readonly error: string;
}

export type Result<T> = Ok<T> | Err;

export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

export function err(error: string): Err {
  return { ok: false, error };
}

/** Текст ошибки из чего угодно, что прилетело в `catch`. */
export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
