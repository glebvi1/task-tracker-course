import { startChunks } from "./chunks.ts";
import { downloading, startDownloader } from "./downloader.ts";
import { writing } from "./idb.ts";
import { isPlaying, startPlayer } from "./player.ts";
import { openLibrary } from "./sync.ts";
import { startUpdates } from "./updates.ts";
import { startUploader, uploading } from "./uploader.ts";
import { recorder, startVoice, voice } from "./voice.ts";

// Запуск ядра раздела «Слушать» — один раз на жизнь страницы. Ядро поднимается и без входа,
// и без сети: последний снимок библиотеки, скачанное и черновики лежат на устройстве, а
// сервер догоняется, когда появится.

let started = false;

export function startListen(): void {
  if (started) {
    return;
  }
  started = true;
  startPlayer();
  void startChunks();
  void openLibrary().then(() => {
    startDownloader();
    void startUploader();
    void startVoice();
  });
  startUpdates(busy);
}

/** Играет, пишется голос или грузится файл — обновление приложения подождёт. */
function busy(): boolean {
  return (
    isPlaying() ||
    recorder.get().phase !== "idle" ||
    voice.get().transcribing !== null ||
    uploading() ||
    downloading() ||
    writing()
  );
}
