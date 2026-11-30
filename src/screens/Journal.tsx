import { type JSX, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import * as api from "#src/api/client.ts";
import type { Day, JournalEntry } from "#src/domain/model.ts";
import {
  dayLabelFull,
  addDays,
  addMonths,
  isDay,
  moscowDay,
  moscowTime,
  monthLabel,
  weekLabel,
} from "#src/domain/time.ts";
import { sheetOpened } from "#src/listen/updates.ts";
import { Confirm } from "#src/screens/listen/Confirm.tsx";
import { Button } from "#src/ui/Button.tsx";
import { DateField } from "#src/ui/DateField.tsx";
import { PageHead } from "#src/ui/PageHead.tsx";
import { Section } from "#src/ui/Section.tsx";
import { Sheet } from "#src/ui/Sheet.tsx";
import { Empty, Failure, Loading } from "#src/ui/State.tsx";
import { VoiceInput } from "#src/ui/VoiceInput.tsx";
import { IconArrowLeft, IconArrowRight } from "#src/ui/icon.tsx";

import styles from "./Journal.module.scss";
import { JournalOverview } from "./JournalOverview.tsx";

export function Journal(): JSX.Element {
  const [params, setParams] = useSearchParams();
  const today = moscowDay();
  const candidate = params.get("date");
  const day = candidate !== null && isDay(candidate) ? candidate : today;
  const mode =
    params.get("view") === "month"
      ? "month"
      : params.get("view") === "week"
        ? "week"
        : "day";
  function open(next: Day, view = mode): void {
    setParams({ date: next, view });
  }
  function step(direction: number): Day {
    return mode === "month"
      ? addMonths(day, direction)
      : addDays(day, direction * (mode === "week" ? 7 : 1));
  }
  return (
    <>
      <PageHead hint="День за днём" title="Дневник" />
      <div className={styles.bar}>
        <div className={styles.period}>
          <button
            className={styles.step}
            aria-label="Предыдущий период"
            type="button"
            onClick={() => {
              open(step(-1));
            }}
          >
            <IconArrowLeft />
          </button>
          <h2 className={styles.periodLabel}>
            {mode === "month"
              ? monthLabel(day)
              : mode === "week"
                ? weekLabel(day)
                : dayLabelFull(day)}
          </h2>
          <button
            className={styles.step}
            aria-label="Следующий период"
            type="button"
            onClick={() => {
              open(step(1));
            }}
          >
            <IconArrowRight />
          </button>
        </div>
        <Button
          disabled={day === today}
          variant="ghost"
          onClick={() => {
            open(today);
          }}
        >
          Сегодня
        </Button>
        <div className={styles.modes} aria-label="Вид дневника">
          {JOURNAL_MODES.map((item) => (
            <button
              key={item.mode}
              className={`${styles.mode} ${mode === item.mode ? styles._on : ""}`}
              aria-pressed={mode === item.mode}
              type="button"
              onClick={() => {
                open(day, item.mode);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      {mode === "day" ? (
        <JournalFeed
          key={day}
          day={day}
          onOpenDay={(next) => {
            open(next, "day");
          }}
        />
      ) : (
        <JournalOverview
          key={`${mode}:${day}`}
          anchor={day}
          mode={mode}
          onOpenDay={(next) => {
            open(next, "day");
          }}
        />
      )}
    </>
  );
}

const JOURNAL_MODES = [
  { mode: "day", label: "День" },
  { mode: "week", label: "Неделя" },
  { mode: "month", label: "Месяц" },
] as const;

export function JournalFeed({
  day,
  onOpenDay,
}: {
  day: Day;
  onOpenDay?: (day: Day) => void;
}): JSX.Element {
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);
  const [failure, setFailure] = useState("");
  const [nonce, setNonce] = useState(0);
  const [editor, setEditor] = useState<JournalEntry | "new" | null>(null);
  const restored = savedDraft(draftKey("new")) !== null;
  useEffect(() => {
    const request = { alive: true };
    void api
      .journal(day, day)
      .then((fresh) => {
        if (request.alive) {
          setEntries(fresh);
          setFailure("");
        }
      })
      .catch((error: unknown) => {
        if (request.alive) {
          setFailure(reason(error));
        }
      });
    return () => {
      request.alive = false;
    };
  }, [day, nonce]);
  const days = [...new Set(entries?.map((entry) => entry.day))]
    .sort()
    .reverse();
  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <Button
          variant="primary"
          onClick={() => {
            setEditor("new");
          }}
        >
          {restored ? "Продолжить запись" : "Новая запись"}
        </Button>
      </div>
      {failure !== "" && (
        <Failure
          text={`Не удалось загрузить дневник: ${failure}`}
          onRetry={() => {
            setNonce((n) => n + 1);
          }}
        />
      )}
      {entries === null && failure === "" && <Loading rows={3} />}
      {entries?.length === 0 && (
        <Empty
          hint="Напишите о дне или надиктуйте — текст можно поправить перед сохранением."
          title="В этот день пока нет записей"
        />
      )}
      {days.map((stamp) => (
        <Section key={stamp} title={dayLabelFull(stamp)}>
          <div className={styles.feed}>
            {ordered(entries ?? [], stamp).map((entry) => (
              <article key={entry.id} className={styles.entry}>
                <div className={styles.entryHead}>
                  <span>{moscowTime(new Date(entry.at))}</span>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setEditor(entry);
                    }}
                  >
                    Изменить
                  </Button>
                </div>
                <p className={styles.text}>{entry.text}</p>
              </article>
            ))}
          </div>
        </Section>
      ))}
      {editor !== null && (
        <JournalEditor
          key={editor === "new" ? "new" : editor.id}
          day={day}
          entry={editor === "new" ? undefined : editor}
          onClose={() => {
            setEditor(null);
          }}
          onDeleted={(id) => {
            setEntries((previous) =>
              (previous ?? []).filter((entry) => entry.id !== id),
            );
            setEditor(null);
          }}
          onSaved={(entry) => {
            setEntries((previous) => {
              const rest = (previous ?? []).filter(
                (item) => item.id !== entry.id,
              );
              return day === entry.day ? [...rest, entry] : rest;
            });
            setEditor(null);
            if (entry.day !== day) {
              onOpenDay?.(entry.day);
            }
          }}
        />
      )}
    </div>
  );
}

interface Draft {
  text: string;
  day: Day;
  requestId: string;
}
function JournalEditor({
  entry,
  day,
  onClose,
  onSaved,
  onDeleted,
}: {
  entry: JournalEntry | undefined;
  day: Day;
  onClose: () => void;
  onSaved: (entry: JournalEntry) => void;
  onDeleted: (id: string) => void;
}): JSX.Element {
  const key = draftKey(entry?.id ?? "new");
  const [draft, setDraft] = useState(
    () =>
      savedDraft(key) ?? {
        text: entry?.text ?? "",
        day: entry?.day ?? day,
        requestId: crypto.randomUUID(),
      },
  );
  const [pending, setPending] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [failure, setFailure] = useState("");
  const lockedRef = useRef(false);
  useEffect(() => sheetOpened(), []);
  function changeDraft(next: Draft): void {
    setDraft(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setFailure(
        "Не удалось сохранить черновик на устройстве. Не закрывайте запись до отправки на сервер.",
      );
    }
  }

  async function save(requestId = draft.requestId): Promise<void> {
    if (lockedRef.current || draft.text.trim() === "" || !isDay(draft.day)) {
      return;
    }
    lockedRef.current = true;
    setPending(true);
    setFailure("");
    setConflict(false);
    try {
      const saved =
        entry === undefined
          ? await api.addJournal(draft.text, draft.day, requestId)
          : await api.updateJournal(entry.id, draft.text, draft.day);
      discardDraft(key);
      onSaved(saved);
    } catch (error) {
      setConflict(error instanceof api.ApiError && error.status === 409);
      setFailure(
        `Не удалось сохранить: ${reason(error)}. Текст и дата сохранены в черновике.`,
      );
    } finally {
      lockedRef.current = false;
      setPending(false);
    }
  }
  async function remove(): Promise<void> {
    if (entry === undefined || lockedRef.current) {
      return;
    }
    lockedRef.current = true;
    setPending(true);
    setFailure("");
    try {
      await api.deleteJournal(entry.id);
      discardDraft(key);
      onDeleted(entry.id);
    } catch (error) {
      setFailure(`Не удалось удалить: ${reason(error)}`);
    } finally {
      lockedRef.current = false;
      setPending(false);
    }
  }
  return (
    <>
      <Sheet
        foot={
          <div className={styles.foot}>
            {conflict && (
              <Button
                disabled={pending || voiceBusy}
                onClick={() => {
                  const requestId = crypto.randomUUID();
                  changeDraft({ ...draft, requestId });
                  void save(requestId);
                }}
              >
                Сохранить отдельной записью
              </Button>
            )}
            {entry !== undefined && (
              <Button
                disabled={pending || voiceBusy}
                variant="danger"
                onClick={() => {
                  setConfirmingDelete(true);
                }}
              >
                Удалить
              </Button>
            )}
            <Button
              disabled={pending || voiceBusy || draft.text.trim() === ""}
              variant="primary"
              onClick={() => {
                void save();
              }}
            >
              {pending ? "Сохраняем…" : "Сохранить"}
            </Button>
          </div>
        }
        head={entry === undefined ? "Новая запись" : "Запись дневника"}
        onClose={() => {
          if (!pending && !voiceBusy) {
            onClose();
          }
        }}
      >
        <div className={styles.editor}>
          <div className={styles.filter}>
            <span>Дата записи</span>
            <DateField
              value={draft.day}
              onChange={(next) => {
                if (next !== null && !pending) {
                  changeDraft({ ...draft, day: next });
                }
              }}
            />
          </div>
          <textarea
            className={styles.input}
            aria-label="Текст записи дневника"
            disabled={pending}
            placeholder="Каким был этот день?"
            value={draft.text}
            onChange={(event) => {
              const text = event.target.value;
              changeDraft({ ...draft, text });
            }}
          />
          <VoiceInput
            disabled={pending}
            onBusyChange={setVoiceBusy}
            onText={(text) => {
              changeDraft({
                ...draft,
                text: draft.text === "" ? text : `${draft.text}\n${text}`,
              });
            }}
          />
          <p className={styles.hint}>
            Черновик сохраняется на этом устройстве. Запись появится в дневнике
            после нажатия «Сохранить».
          </p>
          {failure !== "" && (
            <p className={styles.failure} role="alert">
              {failure}
            </p>
          )}
        </div>
      </Sheet>
      {confirmingDelete && (
        <Confirm
          confirmLabel="Удалить запись"
          danger
          text="Запись будет удалена."
          title="Удалить запись дневника?"
          onCancel={() => {
            setConfirmingDelete(false);
          }}
          onConfirm={() => {
            setConfirmingDelete(false);
            void remove();
          }}
        />
      )}
    </>
  );
}
function ordered(entries: readonly JournalEntry[], day: Day): JournalEntry[] {
  return entries
    .filter((entry) => entry.day === day)
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
function draftKey(id: string): string {
  return `tracker:journal:draft:${id}`;
}
function discardDraft(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* Сохранение на сервере уже завершено. */
  }
}
function savedDraft(key: string): Draft | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("text" in parsed) ||
      !("day" in parsed) ||
      !("requestId" in parsed) ||
      typeof parsed.text !== "string" ||
      typeof parsed.day !== "string" ||
      !isDay(parsed.day) ||
      typeof parsed.requestId !== "string"
    ) {
      return null;
    }
    return { text: parsed.text, day: parsed.day, requestId: parsed.requestId };
  } catch {
    return null;
  }
}
function reason(error: unknown): string {
  return error instanceof Error ? error.message : "нет связи с сервером";
}
export const onlyForTesting = { ordered, savedDraft };
