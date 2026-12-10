import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { BUILTIN_TERMINAL_THEMES, defaultTerminalThemeId, terminalThemeCatalog } from "@/features/terminals/terminal-themes";
import { useEffect, useMemo, useState } from "react";
import { ChoiceTile, PageTabs, Pill, Select, SettingsRow } from "@matrix-os/studio-ui";
import { fixtureActive, launchParams } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { resolvedTheme, useAppearance } from "@/platform/theme";
import { useTerminalAppearance } from "@/features/terminals/appearance";
import { Card, Section, SkeletonRows } from "../parts";

/**
 * 3g Settings · Terminal (Figma 19.1 `3113:57957`): which look terminals use (follow Light/Dark
 * or one pinned look), the gallery of looks, and a live preview. Real data: the account's
 * terminal appearance (`/api/terminal/appearance`, revision-checked) and its imported themes.
 * Import and "Get more" wait for the theme import flow in Studio.
 */
type Filter = "all" | "light" | "dark" | "plugin";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "plugin", label: "Plugins" },
];

export function TerminalPage() {
  const status = useTerminalAppearance((state) => state.status);
  const doc = useTerminalAppearance((state) => state.doc);
  const themes = useTerminalAppearance((state) => state.themes);
  const patch = useTerminalAppearance((state) => state.patch);
  const appMode = useAppearance(resolvedTheme);
  const mode = launchParams.theme ?? appMode;
  const [filter, setFilter] = useState<Filter>("all");
  const fixture = fixtureActive("figma");

  useEffect(() => { void useTerminalAppearance.getState().load(); }, []);

  const catalog = useMemo(() => [...terminalThemeCatalog(themes).values()], [themes]);
  const options = catalog.map((theme) => ({ value: theme.id, label: theme.name }));
  const appearance = doc?.appearance;
  const activeId = appearance ? defaultTerminalThemeId({ appearance, mode }) : "matrix-night";
  const active = catalog.find((theme) => theme.id === activeId) ?? BUILTIN_TERMINAL_THEMES[1]!;
  const shown = catalog.filter((theme) => filter === "all" || (filter === "plugin" ? theme.source === "plugin" : theme.base === filter));

  const change = async (next: Parameters<typeof patch>[0], label: string) => {
    if (fixture) { notify({ tone: "info", title: label, body: "Design fixture: nothing changed." }); return; }
    if (!(await patch(next))) notify({ id: "terminal-look", tone: "error", title: "Couldn't change the terminal look", body: "It may have changed in another window. Try again." });
  };

  // Picking a tile sets the look for the mode it belongs to, or the pinned look.
  const pick = (theme: TerminalTheme) => {
    if (!appearance) return;
    if (appearance.themeSource === "pinned") void change({ pinnedThemeId: theme.id }, theme.name);
    else void change(theme.base === "light" ? { lightThemeId: theme.id } : { darkThemeId: theme.id }, theme.name);
  };

  if (status === "unavailable" && !doc) {
    return <p className="type-small m-0 text-text-muted">Terminal looks aren't available on this computer yet.</p>;
  }

  return (
    <div className="flex flex-col gap-7">
      <Section title="Theme">
        <Card label="Theme">
          {!appearance ? <SkeletonRows count={3} height={52} /> : (
            <>
              <SettingsRow
                title="Theme source"
                description="Follow app mode or pin one theme."
                control={<Select label="Theme source" value={appearance.themeSource} onChange={(value) => void change({ themeSource: value }, "Theme source")}
                  options={[{ value: "follow", label: "Follow app theme" }, { value: "pinned", label: "Pin one theme" }]} />}
              />
              {appearance.themeSource === "follow" ? (
                <>
                  <SettingsRow title="Light look" description="Used while Matrix is light."
                    control={<Select label="Light look" value={appearance.lightThemeId} options={options} onChange={(value) => void change({ lightThemeId: value }, "Light look")} />} />
                  <SettingsRow title="Dark look" description="Used while Matrix is dark."
                    control={<Select label="Dark look" value={appearance.darkThemeId} options={options} onChange={(value) => void change({ darkThemeId: value }, "Dark look")} />} />
                </>
              ) : (
                <SettingsRow title="Pinned look" description="Used in Light and Dark."
                  control={<Select label="Pinned look" value={appearance.pinnedThemeId} options={options} onChange={(value) => void change({ pinnedThemeId: value }, "Pinned look")} />} />
              )}
            </>
          )}
        </Card>
      </Section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <h2 className="type-heading m-0 min-w-0 flex-1 text-text-primary">Gallery</h2>
          <PageTabs label="Show" value={filter} tabs={FILTERS} onChange={(next) => setFilter(next as Filter)} />
        </div>
        <div className="grid grid-cols-4 gap-2.5">
          {shown.map((theme) => (
            <ChoiceTile
              key={theme.id}
              label={theme.name}
              selected={theme.id === activeId || (appearance?.themeSource === "follow" && (theme.id === appearance.lightThemeId || theme.id === appearance.darkThemeId) && theme.base === mode)}
              onSelect={() => pick(theme)}
              tag={theme.source === "plugin" ? <Pill tone="info">Plugin</Pill> : theme.source === "imported" ? <Pill tone="info">Imported</Pill> : undefined}
              preview={<Sample theme={theme} />}
            />
          ))}
          {shown.length === 0 ? <p className="type-small col-span-4 m-0 text-text-muted">No looks here yet.</p> : null}
        </div>
      </section>

      <Card label="Live preview" className="p-3">
        <div className="flex items-center gap-2 pb-2">
          <span className="type-small-medium text-text-primary">Live preview · {active.name}</span>
          <span className="min-w-px flex-1" />
          <span className="type-caption text-text-faint">{appearance?.themeSource === "pinned" ? "Every terminal uses this look." : "Updates open terminals following app theme."}</span>
        </div>
        <Preview theme={active} />
      </Card>
    </div>
  );
}

/** A theme's colours drawn as data (the swatch is the theme itself, not a design token). */
function Sample({ theme }: { theme: TerminalTheme }) {
  return (
    <span className="type-mono flex h-[58px] flex-col justify-center gap-0.5 overflow-hidden whitespace-pre px-2" style={{ background: theme.background, color: theme.foreground }}>
      <span>~/matrix-os $ git status</span>
      <span style={{ color: theme.palette.green }}>On branch fix-ci</span>
      <span><span style={{ color: theme.palette.yellow }}>M</span>  shell/Studio.tsx</span>
    </span>
  );
}

function Preview({ theme }: { theme: TerminalTheme }) {
  return (
    <div className="type-mono flex flex-col gap-0.5 rounded-md px-3.5 py-3" style={{ background: theme.background, color: theme.foreground }}>
      <span>~/matrix-os $ bun run test --filter studio</span>
      <span style={{ color: theme.palette.green }}>✓ shell/studio/tab-bar.test.ts (12)</span>
      <span style={{ color: theme.palette.brightBlack }}>✗ shell/studio/status-bar.test.ts &gt; shows usage segment</span>
      <span>Tests  <span style={{ color: theme.palette.red }}>1 failed</span> | {"411 passed"}</span>
    </div>
  );
}
