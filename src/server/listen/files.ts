import { randomBytes } from "node:crypto";
import { mkdir, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";

import { config } from "#src/server/config.ts";

// Раскладка файлов раздела «Слушать» в `LISTEN_DIR`. В базе лежат только версии (`rev`), а
// путь всегда собирается здесь: имя файла с версией внутри делает его неизменяемым, и отдавать
// его можно с `immutable` — новая обработка даёт новый файл, а не переписывает старый.
//
// Идентификаторы выпусков проверены на границе API (`[A-Za-z0-9_-]`), версии — шестнадцатеричные,
// поэтому выйти за пределы каталога через имя нельзя.

const SUBDIRS = ["audio", "covers", "uploads", "work"] as const;

export function audioFile(id: string, rev: string): string {
  return path.join(config.listen.dir, "audio", `${id}-${rev}.webm`);
}

export function coverFile(id: string, rev: string): string {
  return path.join(config.listen.dir, "covers", `${id}-${rev}.jpg`);
}

/** Исходник выпуска из файла: и недокачанная загрузка, и готовый к обработке файл. */
export function uploadFile(id: string): string {
  return path.join(config.listen.dir, "uploads", id);
}

/** Рабочий каталог одной обработки: скачанный исходник, обложка, промежуточный webm. */
export function workDir(id: string): string {
  return path.join(config.listen.dir, "work", id);
}

export function listenSubdir(name: (typeof SUBDIRS)[number]): string {
  return path.join(config.listen.dir, name);
}

export function newRev(): string {
  return randomBytes(6).toString("hex");
}

let prepared: Promise<void> | null = null;

/** Каталоги создаются один раз на процесс: `statfs` и запись файлов без них падают. */
export function prepareListenDirs(): Promise<void> {
  prepared ??= Promise.all(
    SUBDIRS.map((name) => mkdir(listenSubdir(name), { recursive: true })),
  ).then(function created() {
    // Результат `Promise.all` — массив путей, наружу он не нужен.
  });
  return prepared;
}

/**
 * Хватит ли места, чтобы принять ещё `bytes` и оставить свободными `LISTEN_MIN_FREE_GB`. Диск
 * общий с соседними сервисами, и забить его до конца значило бы уронить и их базы.
 */
export async function roomFor(bytes: number): Promise<boolean> {
  await prepareListenDirs();
  const disk = await statfs(config.listen.dir);
  return disk.bavail * disk.bsize - bytes >= config.listen.minFreeBytes;
}

/** Размер файла или `null`, если его нет. */
export async function fileSize(file: string): Promise<number | null> {
  const info = await stat(file).catch(function missing() {
    return null;
  });
  return info?.isFile() === true ? info.size : null;
}

/** Удаление без ошибки на отсутствующем: уборка идёт по данным базы, а файла могло не быть. */
export async function removeFiles(...files: readonly string[]): Promise<void> {
  const removals = files.map((file) =>
    rm(file, { recursive: true, force: true }),
  );
  await Promise.all(removals);
}
