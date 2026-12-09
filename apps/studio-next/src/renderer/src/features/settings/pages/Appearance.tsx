import { ACCENT_SWATCHES, BUILTIN_THEMES, type ThemeActive, type ThemeSummary } from "@matrix-os/contracts/theme-file";
import { FileUp, FolderOpen, LayoutGrid, Plus } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button, ChoiceTile, GlyphIcon, Icon, Pill, Select, SettingsRow, Swatch, Switch, cx, type SelectOption } from "@matrix-os/studio-ui";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useAppearance, type ThemePreference } from "@/platform/theme";
import { useLocalPrefs } from "../data/local-prefs";
import { Card, Section } from "../parts";
import { useSettings } from "../store";

/**
 * 3g.13 Settings · Appearance (`3050:12976`). Mode, theme and accent are the computer's theme
 * (`themes.list` / `themes.active` / `themes.apply`, revision-checked). Layout, terminal theme,
 * material and motion have no gateway field yet and stay on this device (see local-prefs.ts).
 */
export function AppearancePage() {
  const client = useClient();
  const preference = useAppearance((state) => state.preference);
  const setPreference = useAppearance((state) => state.setPreference);
  const [themes, setThemes] = useState<readonly ThemeSummary[]>([]);
  const [active, setActive] = useState<ThemeActive | null>(null);
  const prefs = useLocalPrefs();
  const fixture = fixtureActive("figma");

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [list, current] = await Promise.all([client.themes.list({}), client.themes.active()]);
        if (!cancelled) { setThemes(list.items.filter((item) => item.status === "ok")); setActive(current); }
      } catch (error: unknown) {
        console.warn("[settings] themes unavailable; showing the built-in themes", error instanceof Error ? error.message : typeof error);
        if (!cancelled) setThemes(BUILTIN_THEMES.map((theme) => ({ ...theme, source: "builtin" as const, has: { chrome: true, terminal: true, editor: false }, status: "ok" as const })));
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [client]);

  const apply = async (change: { themeId?: string; accent?: string | null }, done: string) => {
    if (fixture) { notify({ tone: "info", title: done, body: "Design fixture: nothing changed." }); return; }
    const previous = active;
    if (active) setActive({ ...active, ...change } as ThemeActive);
    try {
      const next = await client.themes.apply({ baseRevision: active?.revision ?? useAppearance.getState().revision ?? 0, ...change });
      setActive(next);
      useAppearance.setState({ revision: next.revision });
    } catch (error: unknown) {
      console.error("[settings] themes.apply failed", error instanceof Error ? error.message : typeof error);
      setActive(previous);
      notify({ tone: "error", title: "Couldn't change the theme", body: "Try again in a moment." });
    }
  };

  const shown = themes.filter((theme) => !theme.more);
  const themeId = active?.themeId ?? "matrix";
  const accent = active?.accent ?? null;

  return (
    <div className="flex flex-col gap-7">
      <Section title="Mode">
        <div role="group" aria-label="Mode" className="grid grid-cols-3 gap-2.5">
          {(["light", "dark", "system"] as const).map((mode) => (
            <ChoiceTile key={mode} label={MODE_LABEL[mode]} selected={preference === mode} onSelect={() => void setPreference(client, mode)} preview={<ModePreview mode={mode} />} />
          ))}
        </div>
      </Section>

      <Section title="Themes" description="Palette generated from base, canvas, accent.">
        <div className="grid grid-cols-4 gap-2.5">
          {shown.map((theme) => (
            <ChoiceTile key={theme.id} label={theme.name} selected={themeId === theme.id} onSelect={() => void apply({ themeId: theme.id }, `${theme.name} theme`)}
              tag={theme.source === "file" ? <Pill tone="info">File</Pill> : undefined}
              preview={<ThemePreview theme={theme} />} />
          ))}
        </div>
      </Section>

      <Section title="Custom themes">
        <Card>
          <SettingsRow title="Theme files" description="Drop theme JSON in ~/system/themes/." control={<Button size="sm" variant="outline" icon={FolderOpen} onClick={() => notify({ tone: "info", title: "Theme files", body: "Put a theme JSON in ~/system/themes/ on this computer. It shows here within a few seconds." })}>Open folder</Button>} />
        </Card>
      </Section>

      <Section title="Accent" description="Overrides theme accent for buttons and focus.">
        <Card>
          <div className="flex h-[52px] items-center gap-1.5 px-3.5">
            <Swatch label="Theme accent" color="var(--brand-accent)" selected={accent === null} onSelect={() => void apply({ accent: null }, "Theme accent")} />
            {ACCENT_SWATCHES.map((hex) => (
              <Swatch key={hex} label={`Accent ${hex}`} color={hex} selected={accent?.toLowerCase() === hex} onSelect={() => void apply({ accent: hex }, "Accent changed")} />
            ))}
            <span className="min-w-0 flex-1" />
            <CustomAccent current={accent} onPick={(hex) => void apply({ accent: hex }, "Accent changed")} />
          </div>
        </Card>
      </Section>

      <Section title="Skins" description="Full UI skins built on Matrix API." action={<Button size="sm" variant="ghost" icon={LayoutGrid} onClick={() => useSettings.getState().open("views-plugins")}>Manage views</Button>}>
        <div className="grid grid-cols-3 gap-2.5">
          {SKINS.map((skin) => (
            <ChoiceTile key={skin.id} label={skin.name} selected={false} onSelect={() => useSettings.getState().open("views-plugins")}
              tag={<Pill tone={skin.sandboxed ? "neutral" : "info"}>{skin.sandboxed ? "View · sandboxed" : "View · first-party"}</Pill>}
              preview={<SkinPreview kind={skin.id} />} />
          ))}
        </div>
      </Section>

      <Section title="Wallpaper" description="Saved locally in system/wallpapers.">
        <Card>
          <div className="flex items-start gap-2.5 p-2.5">
            {WALLPAPERS.map((paper) => (
              <ChoiceTile key={paper.id} width={118} label={paper.label} selected={prefs.wallpaper === paper.id} onSelect={() => prefs.set("wallpaper", paper.id)}
                preview={<span className={cx("block h-14 w-full", paper.className)} />} />
            ))}
            <ChoiceTile width={118} label="Your image" selected={false} onSelect={() => notify({ tone: "info", title: "Your image", body: "Drop an image in ~/system/wallpapers/ on this computer." })}
              preview={<span className="flex h-14 w-full items-center justify-center border border-dashed border-border-strong text-text-muted"><Icon icon={Plus} size={14} /></span>} />
          </div>
        </Card>
      </Section>

      <Section title="Layout">
        <Card>
          <SettingsRow title="Default view" description="Studio, Desktop, or Canvas." control={<Select label="Default view" value={prefs.defaultView} options={VIEWS} onChange={(value) => prefs.set("defaultView", value)} />} />
          <SettingsRow title="Density" control={<Select label="Density" value={prefs.density} options={DENSITY} onChange={(value) => prefs.set("density", value)} />} />
          <SettingsRow title="Text size" control={<Select label="Text size" value={prefs.textSize} options={TEXT_SIZES} onChange={(value) => prefs.set("textSize", value)} />} />
        </Card>
      </Section>

      <Section title="Terminal" description="Palette editor lives in Settings · Terminal.">
        <Card>
          <SettingsRow title="Terminal theme" description="Matches app light and dark mode." control={<Select label="Terminal theme" value={prefs.terminalTheme} options={TERMINAL_THEMES} onChange={(value) => prefs.set("terminalTheme", value)} />} />
          <SettingsRow title="Pin a terminal theme" description="Keep one theme in both modes." control={<Select label="Pin a terminal theme" value={prefs.pinnedTerminalTheme} options={PINNED} onChange={(value) => prefs.set("pinnedTerminalTheme", value)} />} />
          <SettingsRow title="Import a terminal theme" description="Import from Ghostty, iTerm2, or file." control={<Button size="sm" variant="outline" onClick={() => useSettings.getState().open("terminal")}>Import…</Button>} />
          <div className="flex h-11 items-center gap-4 px-4">
            {["Ghostty", "iTerm2", "Terminal (macOS)"].map((app) => (
              <button key={app} type="button" onClick={() => useSettings.getState().open("terminal")} className="type-small flex items-center gap-1.5 rounded-sm text-text-primary hover:underline">
                <span aria-hidden className="size-3.5 rounded-[3px] bg-action-primary" />{app}
              </button>
            ))}
            <button type="button" onClick={() => useSettings.getState().open("terminal")} className="type-small flex items-center gap-1.5 rounded-sm text-text-primary hover:underline">
              <GlyphIcon glyph={FileUp} size={14} className="text-text-muted" />From a file…
            </button>
          </div>
        </Card>
      </Section>

      <Section title="Material">
        <Card>
          <SettingsRow title="Rex material" description="Translucent sidebar (macOS Electron only)." control={<Switch label="Rex material" checked={prefs.material} onChange={(value) => prefs.set("material", value)} />} />
        </Card>
      </Section>

      <Section title="Motion">
        <Card>
          <SettingsRow title="Reduce motion" description="Panels open instantly; dialogs skip the fade." control={<Switch label="Reduce motion" checked={prefs.reduceMotion} onChange={(value) => prefs.set("reduceMotion", value)} />} />
        </Card>
      </Section>
    </div>
  );
}

const MODE_LABEL: Record<ThemePreference, string> = { light: "Light", dark: "Dark", system: "System" };

/** A miniature window drawn with the real tokens of that mode (System shows Light, as Figma does). */
function ModePreview({ mode }: { mode: ThemePreference }) {
  return (
    <span data-theme={mode === "dark" ? "dark" : "light"} className="flex h-[74px] gap-1.5 bg-surface-chrome p-1.5">
      <span className="flex w-1/4 flex-col gap-1 pt-1">
        <span className="h-1 w-3/4 rounded-full bg-sidebar-selected" />
        <span className="h-1 w-1/2 rounded-full bg-sidebar-hover" />
        <span className="h-1 w-2/3 rounded-full bg-sidebar-hover" />
      </span>
      <span className="flex flex-1 flex-col gap-1 rounded-[4px] border border-border-default bg-surface-base p-1.5">
        <span className="h-1 w-1/2 rounded-full bg-border-strong" />
        <span className="h-1 w-3/4 rounded-full bg-sidebar-hover" />
        <span className="h-1 w-2/3 rounded-full bg-sidebar-hover" />
      </span>
    </span>
  );
}

/** Three swatches from the theme's own preview colours (data from `themes.list`). */
function ThemePreview({ theme }: { theme: ThemeSummary }) {
  const block = (color: string) => <span className="h-full flex-1" style={{ background: color }} />;
  return <span className="flex h-9 w-full">{block(theme.preview.background)}{block(theme.preview.foreground)}{block(theme.preview.accent)}</span>;
}

function CustomAccent({ current, onPick }: { current: string | null; onPick(hex: string): void }) {
  const custom = current && !(ACCENT_SWATCHES as readonly string[]).includes(current.toLowerCase()) ? current : ACCENT_SWATCHES[0];
  return (
    <label className="type-small flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-text-primary hover:bg-surface-hover">
      <input type="color" aria-label="Custom accent" value={custom} onChange={(event) => onPick(event.target.value.toLowerCase())} className="sr-only" />
      Custom…
    </label>
  );
}

const SKINS = [
  { id: "xp", name: "XP Classic", sandboxed: false },
  { id: "win11", name: "Win11", sandboxed: false },
  { id: "agents-first", name: "Agents-first", sandboxed: true },
] as const;

function SkinPreview({ kind }: { kind: (typeof SKINS)[number]["id"] }): ReactNode {
  if (kind === "agents-first") {
    return (
      <span className="grid h-[74px] grid-cols-3 gap-1 bg-surface-sunken p-1.5">
        {["bg-tint-needs-you", "bg-tint-failed", "bg-tint-done"].map((tone) => (
          <span key={tone} className="flex flex-col gap-1">{[0, 1, 2].map((index) => <span key={index} className={cx("h-3 rounded-[3px]", tone)} />)}</span>
        ))}
      </span>
    );
  }
  return (
    <span className={cx("relative flex h-[74px] items-center justify-center", kind === "xp" ? "bg-tint-info" : "bg-tint-working")}>
      <span className="h-8 w-1/2 rounded-[4px] bg-surface-base shadow-[var(--shadow-card)]" />
      <span className={cx("absolute inset-x-0 bottom-0 h-1.5", kind === "xp" ? "bg-status-info" : "bg-surface-base")} />
    </span>
  );
}

const WALLPAPERS = [
  { id: "calm", label: "Calm", className: "bg-gradient-to-br from-surface-sunken to-tint-done" },
  { id: "dawn", label: "Dawn", className: "bg-gradient-to-r from-tint-needs-you to-tint-info" },
  { id: "dusk", label: "Dusk", className: "bg-gradient-to-r from-status-working to-status-needs-you" },
  { id: "night", label: "Night", className: "bg-gradient-to-br from-action-primary to-text-muted" },
] as const;

const VIEWS: SelectOption<string>[] = [{ value: "studio", label: "Studio" }, { value: "desktop", label: "Desktop" }, { value: "canvas", label: "Canvas" }];
const DENSITY: SelectOption<string>[] = [{ value: "compact", label: "Compact" }, { value: "comfortable", label: "Comfortable" }];
const TEXT_SIZES: SelectOption<string>[] = ["12", "13", "14", "15"].map((size) => ({ value: size, label: `${size} px` }));
const TERMINAL_THEMES: SelectOption<string>[] = [{ value: "follow", label: "Follow app" }, { value: "light", label: "Always light" }, { value: "dark", label: "Always dark" }];
const PINNED: SelectOption<string>[] = [{ value: "none", label: "Not pinned" }, ...BUILTIN_THEMES.filter((theme) => theme.base === "dark").slice(0, 6).map((theme) => ({ value: theme.id, label: theme.name }))];
