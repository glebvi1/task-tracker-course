import { type JSX, useState } from "react";

import type { Episode } from "#src/domain/listen.ts";
import { coverUrl } from "#src/listen/audio-cache.ts";
import { IconCover } from "#src/ui/icon.tsx";

/**
 * Обложка выпуска. Размер и форму задаёт вызывающий классом на миксине `cover`: у строки,
 * «Продолжить» и плеера они разные. Картинка не пришла (нет сети и не в кэше) — заглушка,
 * а не сломанная иконка браузера.
 */
export function Cover({
  episode,
  className,
}: {
  episode: Pick<Episode, "id" | "coverRev">;
  className: string;
}): JSX.Element {
  const [broken, setBroken] = useState<string | null>(null);
  const rev = episode.coverRev;
  const shown = rev !== null && broken !== rev;
  return (
    <span className={className}>
      {shown ? (
        <img
          alt=""
          decoding="async"
          loading="lazy"
          src={coverUrl(episode.id, rev)}
          onError={() => {
            setBroken(rev);
          }}
        />
      ) : (
        <IconCover />
      )}
    </span>
  );
}
