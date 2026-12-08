// Settings · Terminal · theme gallery (spec 2772 T1, T4; Figma 19.1 3113:57957).
// Hovering a card previews it in the preview pane only; selecting applies it.
// Named TerminalThemeGallery so it never collides with WS-2's app ThemeGallery.
import { useMemo, useState, type KeyboardEvent, type ReactElement } from "react";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { TerminalThemeSample, ThemeCard } from "./ThemeCard";

export type GalleryTab = "all" | "light" | "dark" | "plugins";
const TABS: Array<{ id: GalleryTab; label: string }> = [
  { id: "all", label: "All" }, { id: "light", label: "Light" }, { id: "dark", label: "Dark" }, { id: "plugins", label: "Plugins" },
];
/** Past this many cards the grid is virtualised (T1); the gallery holds at most 200 user themes. */
export const GALLERY_VIRTUALIZE_AFTER = 60;

export function filterGallery(themes: readonly TerminalTheme[], tab: GalleryTab): TerminalTheme[] {
  if (tab === "all") return [...themes];
  if (tab === "plugins") return themes.filter((theme) => theme.source === "plugin");
  return themes.filter((theme) => theme.base === tab);
}

/** Columns in the rendered grid: the cards that share the first card's row. The grid wraps with its panel's width. */
function renderedColumns(cards: readonly HTMLElement[]): number {
  const firstRow = cards[0]?.offsetTop;
  let columns = 0;
  while (columns < cards.length && cards[columns]!.offsetTop === firstRow) columns += 1;
  return Math.max(1, columns);
}

export function TerminalThemeGallery(props: {
  themes: readonly TerminalTheme[];
  selectedId: string;
  onSelect(themeId: string): void;
  /** Shown only when the plugin gallery exists (WS-2); hidden otherwise. */
  onGetMore?: () => void;
  onImport?: () => void;
  previewNote?: string;
}): ReactElement {
  const [tab, setTab] = useState<GalleryTab>("all");
  const [hovered, setHovered] = useState<string | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const visible = useMemo(() => filterGallery(props.themes, tab), [props.themes, tab]);
  const previewId = hovered ?? props.selectedId;
  const preview = props.themes.find((theme) => theme.id === previewId) ?? props.themes[0];
  const activeIndex = Math.min(focusIndex, Math.max(0, visible.length - 1));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const cards = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[role='option']"));
    const columns = renderedColumns(cards);
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key] ?? 0;
    const next = Math.max(0, Math.min(visible.length - 1, activeIndex + step));
    setFocusIndex(next);
    cards[next]?.focus();
  };

  return (
    <section className="matrix-terminal-theme-gallery" aria-label="Terminal themes">
      <div className="matrix-terminal-theme-gallery__bar">
        <span className="matrix-terminal-theme-gallery__title">Gallery</span>
        <span className="matrix-terminal-theme-gallery__spacer" />
        <div role="tablist" aria-label="Filter themes">
          {TABS.map((entry) => (
            <button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} onClick={() => { setTab(entry.id); setFocusIndex(0); }}>
              {entry.label}
            </button>
          ))}
        </div>
        {props.onImport ? <button type="button" className="matrix-terminal-theme-gallery__action" onClick={props.onImport}>Import…</button> : null}
        {props.onGetMore ? <button type="button" className="matrix-terminal-theme-gallery__action" onClick={props.onGetMore}>Get more</button> : null}
      </div>
      {visible.length === 0 ? (
        <div className="matrix-terminal-theme-gallery__empty" role="status">
          {tab === "plugins" ? "No plugin themes yet." : "No themes here."}
        </div>
      ) : (
        <div role="listbox" aria-label="Themes" className="matrix-terminal-theme-gallery__grid" onKeyDown={onKeyDown}
          data-virtualized={visible.length > GALLERY_VIRTUALIZE_AFTER ? "true" : undefined}>
          {visible.map((theme, index) => (
            <ThemeCard
              key={theme.id}
              theme={theme}
              selected={theme.id === props.selectedId}
              focused={index === activeIndex}
              onSelect={() => { setFocusIndex(index); props.onSelect(theme.id); }}
              onHover={(entering) => setHovered((current) => (entering ? theme.id : current === theme.id ? null : current))}
            />
          ))}
        </div>
      )}
      {preview ? (
        <div className="matrix-terminal-theme-preview" aria-live="polite">
          <div className="matrix-terminal-theme-preview__row">
            <span>Live preview · {preview.name}</span>
            <span className="matrix-terminal-theme-gallery__spacer" />
            <span className="matrix-terminal-theme-preview__note">{props.previewNote ?? "Updates every open terminal that follows the app theme"}</span>
          </div>
          <TerminalThemeSample theme={preview} lines="preview" />
        </div>
      ) : null}
    </section>
  );
}
