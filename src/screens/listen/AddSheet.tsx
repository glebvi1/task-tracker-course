import { type JSX, type ReactNode, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useHub } from "#src/listen/hub.ts";
import { addLink, notify, sync } from "#src/listen/sync.ts";
import { sheetOpened } from "#src/listen/updates.ts";
import { startUploads } from "#src/listen/uploader.ts";
import { Sheet } from "#src/ui/Sheet.tsx";
import { IconCheck, IconClose, IconPaste, IconUpload } from "#src/ui/icon.tsx";
import { useNarrow } from "#src/ui/pointer.ts";

import styles from "./AddSheet.module.scss";
import { episodePath, useOnline } from "./data.ts";

type Answer =
  | { kind: "ok"; text: string }
  | { kind: "duplicate"; episodeId: string }
  | { kind: "error"; text: string };

// Добавление выпуска: ссылка или файлы. Типовой путь — два нажатия, «Вставить» и «Добавить», и
// шторка после этого остаётся открытой: следующую ссылку можно вставить сразу. Файлы, наоборот,
// закрывают шторку — загрузка идёт в библиотеке, и смотреть на неё нужно там.
//
// На телефоне это нижняя шторка, на компьютере — модальное окно с зоной перетаскивания.
export function AddSheet({ onClose }: { onClose: () => void }): JSX.Element {
  const navigate = useNavigate();
  const narrow = useNarrow();
  const online = useOnline();
  const diskLow = useHub(sync, (s) => s.library?.diskLow === true);
  const [value, setValue] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const canPaste =
    "clipboard" in navigator && "readText" in navigator.clipboard;

  useEffect(() => sheetOpened(), []);

  useEffect(() => {
    if (narrow) {
      return;
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") {
        onClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [narrow, onClose]);

  async function add(raw: string): Promise<void> {
    if (raw.trim() === "") {
      return;
    }
    const result = await addLink(raw);
    switch (result.kind) {
      case "added": {
        setValue("");
        setAnswer({
          kind: "ok",
          text: online
            ? "Добавлено — выпуск в очереди на обработку"
            : "Добавлено — уйдёт на сервер, когда появится сеть",
        });
        return;
      }
      case "duplicate": {
        setAnswer({ kind: "duplicate", episodeId: result.episodeId });
        return;
      }
      case "rejected": {
        setAnswer({ kind: "error", text: result.text });
        return;
      }
    }
  }

  function paste(): void {
    void navigator.clipboard
      .readText()
      .then((text) => {
        setValue(text.trim());
        setAnswer(null);
      })
      .catch(() => {
        setAnswer({
          kind: "error",
          text: "Нет доступа к буферу обмена — вставьте ссылку вручную",
        });
      });
  }

  function takeFiles(list: readonly File[]): void {
    if (list.length === 0) {
      return;
    }
    void startUploads(list).then((rejected) => {
      for (const r of rejected) {
        notify(`${r.fileName}: ${r.text}`);
      }
    });
    onClose();
  }

  const body: ReactNode = (
    <div className={styles.body}>
      <label className={styles.section} htmlFor="listen-link">
        Ссылка
      </label>
      <form
        className={styles.linkRow}
        onSubmit={(e) => {
          e.preventDefault();
          void add(value);
        }}
      >
        <input
          className={styles.field}
          id="listen-link"
          autoComplete="off"
          autoFocus={!narrow}
          enterKeyHint="done"
          inputMode="url"
          placeholder="Ссылка на видео или выпуск"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setAnswer(null);
          }}
        />
        <div className={styles.buttons}>
          {canPaste && (
            <button className={styles.paste} type="button" onClick={paste}>
              <IconPaste />
              Вставить
            </button>
          )}
          <button
            className={styles.add}
            disabled={value.trim() === ""}
            type="submit"
          >
            Добавить
          </button>
        </div>
      </form>
      <div className={styles.answer} aria-live="polite">
        {answer?.kind === "ok" && (
          <span className={styles.ok}>
            <span className={styles.okMark}>
              <IconCheck />
            </span>
            {answer.text}
          </span>
        )}
        {answer?.kind === "error" && (
          <span className={styles.error}>{answer.text}</span>
        )}
        {answer?.kind === "duplicate" && (
          <span className={styles.ok}>
            Уже в библиотеке
            <button
              className={styles.open}
              type="button"
              onClick={() => {
                void navigate(episodePath(answer.episodeId), { replace: true });
              }}
            >
              Открыть
            </button>
          </span>
        )}
        {answer === null && diskLow && (
          <span className={styles.error}>
            На сервере кончается место — новые выпуски не принимаются
          </span>
        )}
      </div>

      <div className={`${styles.section} ${styles._file}`}>Файл</div>
      <input
        ref={fileRef}
        accept="audio/*,video/*"
        hidden
        multiple
        type="file"
        onChange={(e) => {
          const list = [...(e.target.files ?? [])];
          e.target.value = "";
          takeFiles(list);
        }}
      />
      {narrow ? (
        <>
          <button
            className={styles.pick}
            disabled={!online}
            type="button"
            onClick={() => fileRef.current?.click()}
          >
            <IconUpload />
            Выбрать файл
          </button>
          <div className={styles.caption}>
            {online
              ? "Видео или аудио до 5 ГБ. Можно несколько сразу."
              : "Загрузить файл можно только с сетью"}
          </div>
        </>
      ) : (
        <div
          className={over ? `${styles.zone} ${styles._over}` : styles.zone}
          onDragLeave={() => {
            setOver(false);
          }}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              setOver(true);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOver(false);
            if (online) {
              takeFiles([...e.dataTransfer.files]);
            }
          }}
        >
          <span className={styles.zoneIcon}>
            <IconUpload />
          </span>
          <span className={styles.zoneText}>Перетащите файлы сюда или</span>
          <button
            className={styles.pickInline}
            disabled={!online}
            type="button"
            onClick={() => fileRef.current?.click()}
          >
            Выбрать файл
          </button>
          <span className={styles.caption}>
            {online
              ? "Видео или аудио до 5 ГБ. Можно несколько сразу."
              : "Загрузить файл можно только с сетью"}
          </span>
        </div>
      )}
    </div>
  );

  if (narrow) {
    return (
      <Sheet
        head={<h3 className={styles.title}>Добавить выпуск</h3>}
        onClose={onClose}
      >
        {body}
      </Sheet>
    );
  }

  return (
    <div className={styles.modal}>
      <div className={styles.backdrop} onClick={onClose} />
      <section className={styles.dialog} aria-modal role="dialog">
        <header className={styles.dialogHead}>
          <h3 className={styles.title}>Добавить выпуск</h3>
          <button
            className={styles.close}
            aria-label="Закрыть"
            type="button"
            onClick={onClose}
          >
            <IconClose />
          </button>
        </header>
        {body}
      </section>
    </div>
  );
}
