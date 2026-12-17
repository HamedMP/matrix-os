// The "Theme" card above the gallery (spec 2772 T1; Figma 19.1): theme source,
// then Light look and Dark look, or one Look row when pinned.
import type { ReactElement } from "react";
import type { TerminalAppearance, TerminalAppearancePatch } from "@matrix-os/contracts/terminal-appearance";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select";

function LookSelect(props: { label: string; value: string; themes: readonly TerminalTheme[]; onChange(id: string): void }): ReactElement {
  return (
    <div className="matrix-terminal-settings-row">
      <span className="matrix-terminal-settings-row__label">{props.label}</span>
      <Select value={props.value} onValueChange={props.onChange}>
        <SelectTrigger aria-label={props.label} size="sm" className="matrix-terminal-select"><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          {props.themes.map((theme) => <SelectItem key={theme.id} value={theme.id}>{theme.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

export function ThemeSourceGroup(props: {
  appearance: TerminalAppearance;
  themes: readonly TerminalTheme[];
  onChange(patch: TerminalAppearancePatch): void;
}): ReactElement {
  const { appearance } = props;
  const light = props.themes.filter((theme) => theme.base === "light");
  const dark = props.themes.filter((theme) => theme.base === "dark");
  return (
    <div className="matrix-terminal-settings-card" role="group" aria-label="Theme">
      <div className="matrix-terminal-settings-row">
        <span className="matrix-terminal-settings-row__label">Theme source</span>
        <div role="radiogroup" aria-label="Theme source" className="matrix-terminal-segmented">
          {(["follow", "pinned"] as const).map((source) => (
            <button key={source} type="button" role="radio" aria-checked={appearance.themeSource === source}
              onClick={() => props.onChange({ themeSource: source })}>
              {source === "follow" ? "Follow app theme" : "Pinned"}
            </button>
          ))}
        </div>
      </div>
      {appearance.themeSource === "follow" ? (
        <>
          <LookSelect label="Light look" value={appearance.lightThemeId} themes={light} onChange={(id) => props.onChange({ lightThemeId: id })} />
          <LookSelect label="Dark look" value={appearance.darkThemeId} themes={dark} onChange={(id) => props.onChange({ darkThemeId: id })} />
        </>
      ) : (
        <LookSelect label="Look" value={appearance.pinnedThemeId} themes={props.themes} onChange={(id) => props.onChange({ pinnedThemeId: id })} />
      )}
    </div>
  );
}
