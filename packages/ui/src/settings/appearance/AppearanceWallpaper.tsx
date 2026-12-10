"use client";

import { useId } from "react";
import { Plus } from "lucide-react";
import { AppearanceSection } from "./AppearanceSection.js";

/** OS-bundled wallpapers in Figma's order, with their tile names. */
const BUNDLED: ReadonlyArray<readonly [string, string]> = [
  ["matrix-dawn.webp", "Dawn"], ["matrix-dusk.webp", "Dusk"], ["matrix-night.webp", "Night"],
  ["moraine-lake.jpg", "Lake"], ["macos-light.svg", "Light"], ["xp-bliss.jpg", "Bliss"], ["win11-bloom.jpg", "Bloom"],
];
/** Superseded bundled files older homes still hold (CLAUDE.md wallpaper invariant). */
const SUPERSEDED = new Set(["xp-bliss.svg", "win11-bloom.svg"]);

export interface WallpaperTile { name: string; label: string; url: string }

/** Bundled tiles first (only those present), then the owner's own files by name. */
export function wallpaperTiles(names: readonly string[], urlFor: (name: string) => string): WallpaperTile[] {
  const present = new Set(names);
  const bundled = BUNDLED.filter(([name]) => present.has(name)).map(([name, label]) => ({ name, label, url: urlFor(name) }));
  const own = names.filter((name) => !BUNDLED.some(([bundledName]) => bundledName === name) && !SUPERSEDED.has(name))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, label: name.replace(/\.[^.]+$/, ""), url: urlFor(name) }));
  return [...bundled, ...own];
}

export interface AppearanceWallpaperProps {
  tiles: readonly WallpaperTile[] | null;
  selected: string | null;
  onSelect(name: string): void;
  onUpload?(file: File): void;
  busy?: boolean;
  error?: string | null;
}

/** Figma 3g.13 Wallpaper: tiles saved in system/wallpapers, then Your image. */
export function AppearanceWallpaper({ tiles, selected, onSelect, onUpload, busy = false, error = null }: AppearanceWallpaperProps) {
  const uploadId = useId();
  return (
    <AppearanceSection title="Wallpaper" detail="Saved locally in system/wallpapers.">
      <div className="mx-settings-card mx-wallpapers">
        {tiles === null ? <p role="status" className="mx-appearance__note">Loading wallpapers…</p> : tiles.map((tile) => (
          <button key={tile.name} type="button" className="mx-wallpaper" aria-label={`Wallpaper: ${tile.label}`}
            aria-pressed={tile.name === selected} disabled={busy} onClick={() => onSelect(tile.name)}>
            <img src={tile.url} alt="" loading="lazy" />
            <span>{tile.label}</span>
          </button>
        ))}
        {onUpload ? (
          <label className="mx-wallpaper mx-wallpaper--upload" htmlFor={uploadId}>
            <span className="mx-wallpaper__plus" aria-hidden><Plus size={16} /></span>
            <span>Your image</span>
            <input id={uploadId} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy}
              aria-label="Your image"
              onChange={(event) => { const file = event.target.files?.[0]; if (file) onUpload(file); event.target.value = ""; }} />
          </label>
        ) : null}
      </div>
      {error ? <p role="alert" className="mx-appearance__note mx-this-computer__error">{error}</p> : null}
    </AppearanceSection>
  );
}
