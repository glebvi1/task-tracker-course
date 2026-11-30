import {
  type JSX,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { clock, type Takeaway } from "#src/domain/listen.ts";
import { dayLabel, moscowDay, moscowTime } from "#src/domain/time.ts";
import { useHub } from "#src/listen/hub.ts";
import { jumpTo } from "#src/listen/player.ts";
import { deleteTakeaway, notify } from "#src/listen/sync.ts";
import { recordingsFor, voice } from "#src/listen/voice.ts";
import { Chip } from "#src/ui/Chip.tsx";
import { IconCloudOff, IconCopy, IconEdit, IconTrash } from "#src/ui/icon.tsx";

import { Confirm } from "./Confirm.tsx";
import { Menu, type MenuItem } from "./Menu.tsx";
import styles from "./TakeawayItem.module.scss";
import {
  freshTakeaway,
  openTakeawaySheet,
  RecordingActions,
} from "./TakeawaySheet.tsx";
import { episodePath } from "./data.ts";
import { recordingMark } from "./takeaway.ts";

// Одна запись вывода — одинаковая под плеером и в ленте «Выводы». Текст по месту не правится:
// правка голосом возможна только в шторке, и два разных способа править один вывод путали бы.

/** Сколько живёт подсветка только что сохранённого вывода. */
const FRESH_MS = 1600;

const FEED_PATH = "/listen/takeaways";

export function TakeawayItem({
  takeaway,
  removed,
  fresh = false,
}: {
  takeaway: Takeaway;
  /** Аудио выпуска удалено: таймкод виден, но перематывать уже нечего. */
  removed: boolean;
  fresh?: boolean;
}): JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();
  const rootRef = useRef<HTMLLIElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [editRequest, setEditRequest] = useState(0);
  const editHandledRef = useRef(0);

  const voiceState = useHub(voice, (s) => s);
  const recordings = useMemo(
    () => recordingsFor(voiceState, { takeawayId: takeaway.id }),
    [voiceState, takeaway.id],
  );
  const mark = recordingMark(recordings, voiceState.transcribing);
  const idle = recordings.filter((r) => r.id !== voiceState.transcribing);

  const freshAt = useHub(freshTakeaway, (s) =>
    s?.id === takeaway.id ? s.at : null,
  );
  const lit = useFresh(rootRef, fresh ? "prop" : freshAt);

  // Шторка правки открывается, только когда меню уже сняло свою запись истории: иначе запись
  // шторки легла бы поверх записи меню, и «назад» из шторки вернул бы в открытое меню.
  useEffect(() => {
    if (editRequest === editHandledRef.current || menuOpen) {
      return;
    }
    editHandledRef.current = editRequest;
    openTakeawaySheet(navigate, location, {
      episodeId: takeaway.episodeId,
      takeawayId: takeaway.id,
    });
  }, [
    editRequest,
    menuOpen,
    location,
    navigate,
    takeaway.episodeId,
    takeaway.id,
  ]);

  function onJump(sec: number): void {
    jumpTo(takeaway.episodeId, sec);
    const path = episodePath(takeaway.episodeId);
    if (location.pathname !== path) {
      void navigate(
        path,
        location.pathname === FEED_PATH ? { state: { from: "takeaways" } } : {},
      );
    }
  }

  function onCopy(): void {
    void navigator.clipboard.writeText(takeaway.text).then(
      () => {
        notify("Скопировано");
      },
      () => {
        notify("Не удалось скопировать");
      },
    );
  }

  const items: MenuItem[] = [
    {
      key: "edit",
      label: "Редактировать",
      icon: <IconEdit />,
      onSelect: () => {
        setEditRequest((n) => n + 1);
      },
    },
    {
      key: "copy",
      label: "Скопировать",
      icon: <IconCopy />,
      disabled: takeaway.text === "" || !("clipboard" in navigator),
      onSelect: onCopy,
    },
    {
      key: "remove",
      label: "Удалить",
      icon: <IconTrash />,
      danger: true,
      onSelect: () => {
        setConfirming(true);
      },
    },
  ];

  const at = new Date(takeaway.createdAt);
  const sec = takeaway.timecodeSec;

  return (
    <li
      ref={rootRef}
      className={lit ? `${styles.root} ${styles._fresh}` : styles.root}
    >
      <div className={styles.head}>
        {sec !== null && (
          <button
            className={styles.timecode}
            disabled={removed}
            title={removed ? "Аудио выпуска удалено" : "Перейти к этому месту"}
            type="button"
            onClick={() => {
              onJump(sec);
            }}
          >
            {clock(sec)}
          </button>
        )}
        <span className={styles.stamp}>
          {dayLabel(moscowDay(at))}, {moscowTime(at)}
        </span>
        <Mark mark={mark} />
        <Menu
          className={styles.menu}
          items={items}
          label="Меню вывода"
          open={menuOpen}
          onOpenChange={setMenuOpen}
        />
      </div>

      {takeaway.text !== "" && <p className={styles.text}>{takeaway.text}</p>}

      {idle.length > 0 && (
        <div className={styles.recordings}>
          {idle.map((r) => (
            <RecordingActions key={r.id} recording={r} />
          ))}
        </div>
      )}

      {confirming && !menuOpen && (
        <Confirm
          confirmLabel="Удалить"
          danger
          text="Вывод удалится со всех устройств."
          title="Удалить вывод?"
          onCancel={() => {
            setConfirming(false);
          }}
          onConfirm={() => {
            // Снимаем запись истории подтверждения, а не только сам диалог: иначе «назад»
            // после удаления сработал бы вхолостую.
            void navigate(-1);
            void deleteTakeaway(takeaway.id, takeaway.episodeId).catch(() => {
              notify("Не удалось удалить вывод");
            });
          }}
        />
      )}
    </li>
  );
}

function Mark({
  mark,
}: {
  mark: ReturnType<typeof recordingMark>;
}): JSX.Element | null {
  switch (mark) {
    case "transcribing": {
      return <Chip tone="off">Расшифровывается</Chip>;
    }
    case "offline": {
      return (
        <Chip icon={<IconCloudOff />} tone="off">
          Расшифруется, когда появится сеть
        </Chip>
      );
    }
    case "empty": {
      return <Chip tone="warn">Речь не распознана</Chip>;
    }
    case null: {
      return null;
    }
  }
}

/**
 * Подсветка на `FRESH_MS` от момента сохранения и прокрутка в вид. Ставится кадром позже
 * монтирования: запись, только что появившаяся в ленте, должна успеть встать на место, иначе
 * прокрутка промахнётся.
 */
function useFresh(
  ref: RefObject<HTMLLIElement | null>,
  trigger: number | string | null,
): boolean {
  const [litFor, setLitFor] = useState<number | string | null>(null);

  useEffect(() => {
    if (trigger === null) {
      return;
    }
    const left =
      typeof trigger === "number"
        ? FRESH_MS - (Date.now() - trigger)
        : FRESH_MS;
    if (left <= 0) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      ref.current?.scrollIntoView({ block: "nearest" });
      setLitFor(trigger);
    });
    const timer = window.setTimeout(() => {
      setLitFor(null);
    }, left);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [ref, trigger]);

  return trigger !== null && litFor === trigger;
}
