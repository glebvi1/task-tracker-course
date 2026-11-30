import { type JSX, useMemo } from "react";

import { useHub } from "#src/listen/hub.ts";
import { episodeOrder } from "#src/listen/rules.ts";
import { sync } from "#src/listen/sync.ts";
import { Empty, Loading } from "#src/ui/State.tsx";

import styles from "./EpisodeTakeaways.module.scss";
import { TakeawayItem } from "./TakeawayItem.tsx";
import { useEpisodeView, useTakeaways } from "./data.ts";

// Выводы под плеером. Сначала — по ходу выпуска, как главы; общие ниже, отдельным блоком:
// у них нет места в выпуске, и вставлять их между таймкодами значило бы врать о порядке.
// Отступ над секцией задаёт экран выпуска — он же знает, что стоит выше.
export function EpisodeTakeaways({
  episodeId,
}: {
  episodeId: string;
}): JSX.Element {
  const ready = useHub(sync, (s) => s.ready);
  const all = useTakeaways();
  const view = useEpisodeView(episodeId);
  const ordered = useMemo(
    () => episodeOrder(all.filter((t) => t.episodeId === episodeId)),
    [all, episodeId],
  );
  const timed = ordered.filter((t) => t.timecodeSec !== null);
  const general = ordered.filter((t) => t.timecodeSec === null);
  const removed = view?.episode.removed === true;

  return (
    <section>
      <div className={styles.head}>
        <h2 className={styles.title}>Выводы</h2>
        {ordered.length > 0 && (
          <span className={styles.count}>{ordered.length}</span>
        )}
      </div>

      {!ready ? (
        <Loading rows={2} />
      ) : ordered.length === 0 ? (
        <Empty
          hint="Нажмите „＋ Вывод“, когда придёт мысль — таймкод подставится сам."
          title="Выводов по выпуску пока нет"
        />
      ) : (
        <>
          {timed.length > 0 && (
            <ol className={styles.list}>
              {timed.map((t) => (
                <TakeawayItem key={t.id} removed={removed} takeaway={t} />
              ))}
            </ol>
          )}
          {general.length > 0 && (
            <>
              {timed.length > 0 && (
                <h3 className={styles.general}>Без таймкода</h3>
              )}
              <ol className={styles.list}>
                {general.map((t) => (
                  <TakeawayItem key={t.id} removed={removed} takeaway={t} />
                ))}
              </ol>
            </>
          )}
        </>
      )}
    </section>
  );
}
