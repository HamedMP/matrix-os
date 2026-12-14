import type { ComponentProps } from "react";

type WallpaperTileProps = Pick<ComponentProps<"button">, "onClick" | "disabled"> & {
  readonly label: string;
  readonly url?: string | undefined;
  readonly selected: boolean;
};

const WallpaperTile = ({ label, url, selected, ...props }: WallpaperTileProps) => (
  <button
    type="button"
    aria-pressed={selected}
    {...props}
    className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-ring aria-pressed:ring-1 aria-pressed:ring-ring disabled:opacity-60"
  >
    {url ? (
      <img alt="" src={url} draggable={false} loading="lazy" className="aspect-video w-full object-cover" />
    ) : (
      <span aria-hidden="true" className="desktop-calm-preview aspect-video w-full" />
    )}
    <span className="truncate px-2 py-1 text-small">{label}</span>
  </button>
);

export { WallpaperTile };
