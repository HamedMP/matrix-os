import { useState } from "react";
import { LetterTile } from "@matrix-os/studio-ui";
import { iconCandidates } from "./api";

/** An app's shipped icon (`system/icons/<slug>.png|svg`), or its first letter when it has none. */
export function AppIcon({ slug, name, size = 16 }: { slug: string | undefined; name: string; size?: 16 | 20 | 24 | 40 | 72 }) {
  const candidates = iconCandidates(slug);
  const [failed, setFailed] = useState<{ key: string; index: number }>({ key: slug ?? "", index: 0 });
  // A new slug starts over at the first candidate (reset during render, no effect needed).
  const index = failed.key === (slug ?? "") ? failed.index : 0;
  const src = candidates[index];
  if (!src) return size <= 24 ? <LetterTile letter={name} size={size === 16 ? 16 : size === 20 ? 20 : 24} /> : <span className="type-heading flex items-center justify-center rounded-lg bg-surface-hover text-text-muted" style={{ width: size, height: size }}>{name.slice(0, 1)}</span>;
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      draggable={false}
      onError={() => setFailed({ key: slug ?? "", index: index + 1 })}
      className="shrink-0 rounded-[22%] object-contain"
    />
  );
}
