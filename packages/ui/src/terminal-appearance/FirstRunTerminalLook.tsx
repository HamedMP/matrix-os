import { useId, useState, type KeyboardEvent } from "react";
import { Download } from "lucide-react";
import { BUILTIN_TERMINAL_THEMES } from "@matrix-os/terminal-themes";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { Button } from "../Button.js";
import { Switch } from "../studio/primitives/Switch.js";
import type { DetectedThemeSource } from "./ImportThemesDialog.js";
import { ThemeCard } from "./ThemeCard.js";

const builtInLooks = BUILTIN_TERMINAL_THEMES.filter(({ id }) => ["matrix-light", "matrix-night", "paper", "midnight"].includes(id));

export interface FirstRunLookSelection {
  themeId: string;
  followAppTheme: boolean;
}

interface FirstRunTerminalLookProps {
  initialThemeId: string;
  initialFollowAppTheme: boolean;
  importedCount?: number;
  importedThemes?: readonly TerminalTheme[];
  detected?: readonly (Pick<DetectedThemeSource, "app" | "label"> & { count: number })[];
  onPreview?(themeId: string): void;
  onImport?(app: DetectedThemeSource["app"]): void;
  onContinue(selection: FirstRunLookSelection): void;
  onSkip(): void;
}

/** Frame 19.4. The host supplies detection results and commits the selection on Continue. */
export function FirstRunTerminalLook(props: FirstRunTerminalLookProps) {
  const titleId = useId();
  const switchId = useId();
  const looks = props.importedThemes?.length ? [...builtInLooks, ...props.importedThemes] : builtInLooks;
  const [selectedId, setSelectedId] = useState(() => looks.find(look => look.id === props.initialThemeId)?.id ?? "matrix-night");
  const [follow, setFollow] = useState(props.initialFollowAppTheme);

  const selected = looks.find(look => look.id === selectedId)!;
  const followHint = follow ? `${selected.name} applies in ${selected.base === "light" ? "Light" : "Dark"} mode.` : undefined;

  function select(id: string) {
    setSelectedId(id);
    props.onPreview?.(id);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = looks.findIndex(look => look.id === selectedId);
    let next: number;
    switch (event.key) {
      case "ArrowLeft": case "ArrowUp": next = Math.max(0, current - 1); break;
      case "ArrowRight": case "ArrowDown": next = Math.min(looks.length - 1, current + 1); break;
      case "Home": next = 0; break;
      case "End": next = looks.length - 1; break;
      default: return;
    }
    event.preventDefault();
    select(looks[next]!.id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')[next]?.focus();
  }

  return (
    <section className="st-first-terminal-look" aria-labelledby={titleId}>
      <h2 id={titleId}>Pick a terminal look</h2>
      <p>Applies to all terminals.</p>
      <div role="listbox" aria-label="Terminal looks" aria-description={followHint} className="st-first-terminal-look-grid" onKeyDown={onKeyDown}>
        {looks.map(look => <ThemeCard key={look.id} theme={look} selected={look.id === selectedId}
          focused={look.id === selectedId} onSelect={() => select(look.id)} />)}
      </div>
      {props.detected?.filter(source => source.count > 0).map(source => (
        <div className="st-first-terminal-look-detection" key={source.app}>
          <Download aria-hidden size={14} />
          <span>{source.count} {source.label} {source.count === 1 ? "theme" : "themes"} found</span>
          {props.onImport && <Button tone="studio" size="sm" variant="outline" onClick={() => props.onImport?.(source.app)}>Import</Button>}
        </div>
      ))}
      {Boolean(props.importedCount) && <div role="status">{props.importedCount} {props.importedCount === 1 ? "theme" : "themes"} imported</div>}
      <div className="st-first-terminal-look-row">
        <label htmlFor={switchId} title={followHint}>Follow app theme</label><Switch id={switchId} label="Follow app theme" checked={follow} onCheckedChange={setFollow} />
      </div>
      <div className="st-first-terminal-look-row">
        <Button tone="studio" variant="ghost" onClick={props.onSkip}>Skip</Button>
        <Button tone="studio" onClick={() => props.onContinue({ themeId: selectedId, followAppTheme: follow })}>Continue</Button>
      </div>
    </section>
  );
}
