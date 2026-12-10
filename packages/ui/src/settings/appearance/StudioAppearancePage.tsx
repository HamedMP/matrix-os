"use client";

import type { ReactNode } from "react";
import type { TerminalLooks } from "../../terminal-appearance/use-terminal-looks.js";
import { useStudioDensity } from "../../studio/density.js";
import { useReduceMotion } from "../../studio/reduce-motion.js";
import { AppearanceSection } from "./AppearanceSection.js";
import { AppearanceSkins, type AppearanceSkinsProps } from "./AppearanceSkins.js";
import { AppearanceWallpaper, type AppearanceWallpaperProps } from "./AppearanceWallpaper.js";
import { AppearanceLayout, AppearanceMaterial, AppearanceMotion, type AppearanceLayoutProps } from "./AppearanceRows.js";
import { AppearanceTerminal } from "./AppearanceTerminal.js";

export interface StudioAppearancePageProps {
  /** The host's account theme block: Mode, Themes, Custom themes, Accent. */
  themes: ReactNode;
  /** null while the host has no view registry. */
  skins: AppearanceSkinsProps | null;
  wallpaper: AppearanceWallpaperProps | null;
  /** Layout › Default view: the remembered presentation on this host. */
  view: AppearanceLayoutProps["view"];
  textSize?: AppearanceLayoutProps["textSize"];
  /** null while the account's terminal looks are unavailable on this host. */
  terminal: TerminalLooks | null;
  material: { state: { supported: boolean; enabled: boolean } | null; onChange?(on: boolean): void };
  preview: { label: string; content: ReactNode } | null;
  /** t14m: Typography and Dock, below Figma's sections in a collapsed group. */
  more?: ReactNode;
}

/**
 * Settings › Appearance (Figma 3g.13 3050:12976) for Studio on Web and Electron. Density and Reduce motion are
 * owner preferences the page reads itself; everything else comes from the host adapter.
 */
export function StudioAppearancePage({ themes, skins, wallpaper, view, textSize, terminal, material, preview, more }: StudioAppearancePageProps) {
  const [density, setDensity] = useStudioDensity();
  const [motion, setMotion] = useReduceMotion();
  return (
    <div className="mx-appearance">
      {themes}
      {skins ? <AppearanceSkins {...skins} /> : null}
      {wallpaper ? <AppearanceWallpaper {...wallpaper} /> : null}
      <AppearanceLayout view={view} density={{ value: density, onChange: (next) => setDensity(next as typeof density) }}
        {...(textSize ? { textSize } : {})} />
      {terminal ? <AppearanceTerminal looks={terminal} /> : null}
      <AppearanceMaterial state={material.state} {...(material.onChange ? { onChange: material.onChange } : {})} />
      <AppearanceMotion value={motion} onChange={setMotion} />
      {preview ? (
        <AppearanceSection title="Live preview" action={<span className="mx-appearance__note">{preview.label}</span>}>
          <div className="mx-settings-card mx-appearance__preview">{preview.content}</div>
        </AppearanceSection>
      ) : null}
      {more ? (
        <details className="mx-appearance__more">
          <summary>More</summary>
          <div className="mx-appearance__more-body">{more}</div>
        </details>
      ) : null}
    </div>
  );
}
