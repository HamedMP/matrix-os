"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { ACCENT_SWATCHES, THEME_DEFAULT_ACCENT_SWATCH, type ThemeActive, type ThemeList, type ThemeSummary } from "@matrix-os/contracts/theme-file";
import { ACCENT_NAMES, checkCustomAccent, themeGallerySections } from "./model.js";
import { ModePreview } from "./ModePreview.js";

export interface ThemeGalleryProps {
  themes: ThemeList | null;
  active: ThemeActive | null;
  /** Offline: apply is disabled with a reason. */
  offline?: boolean;
  onApply(patch: { themeId?: string; mode?: ThemeActive["mode"]; accent?: string | null }): void;
  onOpenFolder?(): void;
}

const PRIMARY = "var(--text-primary, var(--foreground, #171717))";
const SECONDARY = "var(--text-secondary, var(--muted-foreground, #737373))";
const LINE = "var(--border-default, #e5e5e5)";
const TILE_GRID = "grid grid-cols-1 gap-[10px] @min-[350px]:grid-cols-2 @min-[530px]:grid-cols-3 @min-[710px]:grid-cols-4";

function Heading({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="mb-2">
      <h3 className="text-[15px] leading-5 font-semibold" style={{ color: PRIMARY }}>{title}</h3>
      {detail ? <p className="text-[12px]" style={{ color: SECONDARY }}>{detail}</p> : null}
    </div>
  );
}

function ThemeTile({ theme, selected, disabled, onPick }: { theme: ThemeSummary; selected: boolean; disabled: boolean; onPick(): void }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`Theme: ${theme.name}${selected ? ", applied" : ""}`}
      disabled={disabled}
      onClick={onPick}
      className="flex min-w-0 flex-col gap-2 rounded-[14px] border p-2 text-left aria-pressed:border-2 disabled:opacity-60"
      style={{ borderColor: selected ? PRIMARY : LINE }}
    >
      <span className="flex h-10 overflow-hidden rounded-md">
        <span className="flex-1" style={{ background: theme.preview.background }} />
        <span className="flex-1" style={{ background: theme.preview.foreground }} />
        <span className="flex-1" style={{ background: theme.preview.accent }} />
      </span>
      <span className="flex items-center justify-between text-[12px] leading-4 font-medium" style={{ color: PRIMARY }}>
        <span className="truncate">{theme.name}</span>
        {theme.source !== "builtin" ? <span className="rounded px-1 text-[10px] font-medium" style={{ background: "rgba(59,130,246,0.12)", color: "#2563eb" }}>{theme.source === "file" ? "File" : "App"}</span> : null}
        {selected ? <Check size={14} aria-hidden="true" /> : null}
      </span>
    </button>
  );
}

/** Appearance blocks WS-2 owns (3g.13, spec 2773 T5): Mode, Themes, Custom themes, Accent. */
export function ThemeGallery({ themes, active, offline, onApply, onOpenFolder }: ThemeGalleryProps) {
  const sections = themeGallerySections(themes);
  const [showMore, setShowMore] = useState(false);
  const [custom, setCustom] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const [customError, setCustomError] = useState<string | null>(null);
  const disabled = Boolean(offline) || active === null;
  const tile = (theme: ThemeSummary) => (
    <ThemeTile key={theme.id} theme={theme} selected={active?.themeId === theme.id} disabled={disabled} onPick={() => onApply({ themeId: theme.id })} />
  );

  return (
    <div className="@container flex flex-col gap-6">
      {offline ? <p role="status" className="text-[12px]" style={{ color: SECONDARY }}>Reconnect to change themes</p> : null}
      {active?.fellBack ? <p role="status" className="text-[12px]" style={{ color: SECONDARY }}>Your theme file is gone, so Matrix is showing.</p> : null}

      <section>
        <Heading title="Mode" />
        <div role="radiogroup" aria-label="Mode" className="grid grid-cols-3 gap-[12px]">
          {(["light", "dark", "system"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={active?.mode === mode}
              disabled={disabled}
              onClick={() => onApply({ mode })}
              className="flex min-w-0 flex-col gap-2 rounded-[14px] border p-2 text-left text-[13px] leading-[18px] font-medium capitalize aria-checked:border-[1.5px] disabled:opacity-60"
              style={{ borderColor: active?.mode === mode ? PRIMARY : LINE, color: PRIMARY }}
            >
              <ModePreview mode={mode} />
              <span className="flex items-center gap-1.5 px-1">
                {mode}
                {active?.mode === mode ? <Check size={14} aria-hidden="true" /> : null}
              </span>
            </button>
          ))}
        </div>
      </section>

      <section>
        <Heading title="Themes" detail="Palette generated from base, canvas, accent." />
        <div className={TILE_GRID}>
          {sections.primary.map(tile)}
          {sections.files.map(tile)}
        </div>
        {sections.more.length > 0 ? (
          <div className="mt-2">
            <button type="button" aria-expanded={showMore} onClick={() => setShowMore(!showMore)} className="text-[12px] underline" style={{ color: SECONDARY }}>
              {showMore ? "Fewer themes" : `More themes (${sections.more.length})`}
            </button>
            {showMore ? <div className={`mt-2 ${TILE_GRID}`}>{sections.more.map(tile)}</div> : null}
          </div>
        ) : null}
        {sections.rejected.length > 0 ? (
          <ul aria-label="Rejected themes" className="mt-3 flex flex-col gap-1">
            {sections.rejected.map((theme) => (
              <li key={theme.id} className="text-[12px]" style={{ color: SECONDARY }}>
                <span style={{ color: PRIMARY }}>{theme.name}</span> · rejected:{" "}
                {theme.rejection?.reason === "contrast"
                  ? `${theme.rejection.pair} is ${theme.rejection.ratio}:1, needs 4.5:1`
                  : theme.rejection?.reason === "too_large" ? "file is over 64 KB" : "not a valid theme file"}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section>
        <Heading title="Custom themes" />
        <div className="flex items-center justify-between rounded-lg border px-3 py-2.5" style={{ borderColor: LINE }}>
          <div>
            <div className="text-[13px] font-medium" style={{ color: PRIMARY }}>Theme files</div>
            <div className="text-[12px]" style={{ color: SECONDARY }}>
              Drop theme JSON in ~/system/themes/.
              {themes && themes.skipped > 0 ? ` · skipped: too many themes (${themes.skipped})` : ""}
            </div>
          </div>
          {onOpenFolder ? <button type="button" onClick={onOpenFolder} className="rounded-md border px-2.5 py-1 text-[12px]" style={{ borderColor: LINE, color: PRIMARY }}>Open folder</button> : null}
        </div>
      </section>

      <section>
        <Heading title="Accent" detail="Overrides theme accent for buttons and focus." />
        <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5" style={{ borderColor: LINE }}>
          {ACCENT_SWATCHES.map((hex) => {
            const accent = hex === THEME_DEFAULT_ACCENT_SWATCH ? null : hex;
            const selected = active?.accent === accent;
            return (
              <button
                key={hex}
                type="button"
                aria-pressed={selected}
                aria-label={`Accent: ${ACCENT_NAMES[hex]}${selected ? ", applied" : ""}`}
                title={accent === null ? "Use theme accent" : undefined}
                disabled={disabled}
                onClick={() => onApply({ accent: selected ? null : accent })}
                className="h-6 w-6 rounded-full disabled:opacity-60"
                style={{ background: hex, outline: selected ? `2px solid ${PRIMARY}` : undefined, outlineOffset: 2 }}
              />
            );
          })}
          {/* Figma 3g.13: the row ends in 'Custom…'; the hex field opens from it. */}
          {!customOpen ? (
            <button type="button" disabled={disabled} onClick={() => setCustomOpen(true)} className="ml-auto text-[12px]" style={{ color: PRIMARY }}>Custom…</button>
          ) : <form
            className="ml-auto flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              const appliedTheme = themes?.items.find((theme) => theme.id === active?.themeId);
              const checked = checkCustomAccent(custom, appliedTheme?.preview.background ?? (active?.mode === "dark" ? "#0d0c0c" : "#fafafa"));
              if (!checked.ok) { setCustomError(checked.message); return; }
              setCustomError(null);
              onApply({ accent: checked.hex });
            }}
          >
            <label className="sr-only" htmlFor="matrix-custom-accent">Custom accent</label>
            <input id="matrix-custom-accent" value={custom} onChange={(event) => setCustom(event.target.value)} placeholder="#hex" disabled={disabled} autoFocus
              className="w-20 rounded border px-1.5 py-0.5 text-[12px]" style={{ borderColor: LINE }} />
            <button type="submit" disabled={disabled} className="text-[12px]" style={{ color: PRIMARY }}>Apply accent</button>
          </form>}
        </div>
        {customError ? <p role="alert" className="mt-1 text-[12px]" style={{ color: "#dc2626" }}>{customError}</p> : null}
      </section>
    </div>
  );
}
