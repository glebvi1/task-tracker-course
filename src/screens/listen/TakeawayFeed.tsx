import { type JSX, useMemo } from "react";
import { Link } from "react-router-dom";

import type { Episode, Takeaway } from "#src/domain/listen.ts";
import { useHub } from "#src/listen/hub.ts";
import { feedGroups, takeawayMatches } from "#src/listen/rules.ts";
import { sync } from "#src/listen/sync.ts";
import { Chip } from "#src/ui/Chip.tsx";
import { Empty, Loading } from "#src/ui/State.tsx";

import { Cover } from "./Cover.tsx";
import styles from "./TakeawayFeed.module.scss";
import { TakeawayItem } from "./TakeawayItem.tsx";
import { episodePath, useEpisodeViews, useTakeaways } from "./data.ts";

// Режим «Выводы»: все выводы лентой, свежие сверху. Поиск фильтрует выводы до группировки —
// иначе шапка выпуска оставалась бы над пустой группой, из которой всё отфильтровано.
export function TakeawayFeed({ query }: { query: string }): JSX.Element {
  const ready = useHub(sync, (s) => s.ready);
  const takeaways = useTakeaways();
  const views = useEpisodeViews();
  const episodes = useMemo(
    () => new Map(views.map((v) => [v.id, v.episode])),
    [views],
  );
  const groups = useMemo(
    () =>
      feedGroups(
        takeaways.filter((t) =>
          takeawayMatches(t, episodes.get(t.episodeId)?.title ?? "", query),
        ),
      ),
    [takeaways, episodes, query],
  );

  if (!ready) {
    return <Loading rows={4} />;
  }
  if (takeaways.length === 0) {
    return (
      <div className={styles.empty}>
        <Empty
          hint="Слушая выпуск, нажмите „＋ Вывод“ — текстом или голосом. Таймкод подставится сам."
          title="Выводов пока нет"
        />
      </div>
    );
  }
  if (groups.length === 0) {
    return (
      <div className={styles.empty}>
        <Empty title="Ничего не нашлось" />
      </div>
    );
  }
  return (
    <div className={styles.root}>
      {groups.map((g) => (
        <Group
          key={`${g.episodeId}:${g.items[0]?.id ?? ""}`}
          episode={episodes.get(g.episodeId) ?? null}
          episodeId={g.episodeId}
          items={g.items}
        />
      ))}
    </div>
  );
}

function Group({
  episodeId,
  episode,
  items,
}: {
  episodeId: string;
  episode: Episode | null;
  items: readonly Takeaway[];
}): JSX.Element {
  const removed = episode?.removed === true;
  return (
    <section>
      <Link
        className={removed ? `${styles.head} ${styles._removed}` : styles.head}
        state={{ from: "takeaways" }}
        to={episodePath(episodeId)}
      >
        <Cover
          className={styles.cover}
          episode={episode ?? { id: episodeId, coverRev: null }}
        />
        <span className={styles.headMain}>
          <span className={styles.episodeTitle}>
            {episode?.title ?? "Выпуск не найден"}
          </span>
          {episode !== null && episode.author !== "" && (
            <span className={styles.author}>{episode.author}</span>
          )}
        </span>
        {removed && <Chip tone="off">аудио удалено</Chip>}
      </Link>
      <ol className={styles.list}>
        {items.map((t) => (
          <TakeawayItem key={t.id} removed={removed} takeaway={t} />
        ))}
      </ol>
    </section>
  );
}
