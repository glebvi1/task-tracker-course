import { type JSX, type PointerEvent, useRef, useState } from "react";

import { clock } from "#src/domain/listen.ts";
import { SKIP_SEC } from "#src/listen/rules.ts";

import styles from "./Scrubber.module.scss";

// Ползунок позиции. Перемотка — на отпускании пальца: на трёхчасовом выпуске каждый пиксель —
// десятки секунд, и человек целится по крупной подписи времени над пальцем, а не по полосе.
// Под дорожкой видно, какие куски уже лежат на устройстве, — по ним понятно, докуда хватит
// без сети.
export function Scrubber({
  position,
  duration,
  spans,
  disabled = false,
  onSeek,
}: {
  position: number;
  duration: number;
  spans: readonly { from: number; to: number }[];
  disabled?: boolean;
  onSeek: (sec: number) => void;
}): JSX.Element {
  const trackRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const shown = drag ?? position;
  const share =
    duration > 0 ? Math.min(100, Math.max(0, (shown / duration) * 100)) : 0;

  function secondsAt(clientX: number): number {
    const rect = trackRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width === 0) {
      return position;
    }
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return ratio * duration;
  }

  function onDown(e: PointerEvent<HTMLDivElement>): void {
    if (disabled || duration <= 0) {
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag(secondsAt(e.clientX));
  }

  function onMove(e: PointerEvent<HTMLDivElement>): void {
    if (drag !== null) {
      setDrag(secondsAt(e.clientX));
    }
  }

  function onUp(e: PointerEvent<HTMLDivElement>): void {
    if (drag === null) {
      return;
    }
    const target = secondsAt(e.clientX);
    setDrag(null);
    onSeek(target);
  }

  const cls = [
    styles.root,
    drag !== null ? styles._dragging : "",
    disabled ? styles._disabled : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={styles.wrap}>
      <div
        className={cls}
        aria-disabled={disabled}
        aria-label="Позиция выпуска"
        aria-valuemax={Math.round(duration)}
        aria-valuemin={0}
        aria-valuenow={Math.round(shown)}
        aria-valuetext={`${clock(shown)} из ${clock(duration)}`}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        onKeyDown={(e) => {
          if (disabled) {
            return;
          }
          const delta =
            e.key === "ArrowLeft"
              ? -SKIP_SEC
              : e.key === "ArrowRight"
                ? SKIP_SEC
                : 0;
          if (delta !== 0) {
            e.preventDefault();
            e.stopPropagation();
            onSeek(position + delta);
          }
        }}
        onPointerCancel={() => {
          setDrag(null);
        }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
      >
        <div ref={trackRef} className={styles.track}>
          {spans.map((s) => (
            <span
              key={s.from}
              className={styles.saved}
              style={{
                left: `${String(s.from * 100)}%`,
                width: `${String((s.to - s.from) * 100)}%`,
              }}
            />
          ))}
          <span
            className={styles.played}
            style={{ width: `${String(share)}%` }}
          />
        </div>
        <span className={styles.thumb} style={{ left: `${String(share)}%` }} />
        {drag !== null && (
          <span
            className={styles.bubble}
            style={{
              left: `clamp(40px, ${String(share)}%, calc(100% - 40px))`,
            }}
          >
            {clock(drag)}
          </span>
        )}
      </div>
      <div
        className={
          drag === null ? styles.times : `${styles.times} ${styles._dragging}`
        }
      >
        <span>{clock(shown)}</span>
        <span>−{clock(Math.max(0, duration - shown))}</span>
      </div>
    </div>
  );
}
