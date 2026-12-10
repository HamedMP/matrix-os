"use client";

import { useState } from "react";
import { FileText } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../Select.js";
import { Button } from "../../Button.js";
import { ImportThemesDialog } from "../../terminal-appearance/ImportThemesDialog.js";
import type { TerminalLooks } from "../../terminal-appearance/use-terminal-looks.js";
import { AppearanceSection } from "./AppearanceSection.js";

const NOT_PINNED = "__not_pinned__";
const IMPORT_SOURCES = ["Ghostty", "iTerm2", "Terminal (macOS)"] as const;

/**
 * Figma 3g.13 Terminal: follow the app's light and dark mode, or pin one theme for both; import themes from Ghostty,
 * iTerm2, Terminal or a file. The palette editor stays on Settings › Terminal.
 */
export function AppearanceTerminal({ looks }: { looks: TerminalLooks }) {
  const [importing, setImporting] = useState(false);
  const { state } = looks;
  const ready = state.status === "ready" ? state : null;
  const pinned = ready?.appearance.themeSource === "pinned";
  return (
    <AppearanceSection title="Terminal" detail="Palette editor lives in Settings · Terminal.">
      <div className="mx-settings-card mx-pool__behavior-card">
        {state.status === "unavailable" ? <p className="mx-appearance__note mx-appearance__card-note">Terminal looks are unavailable on this computer.</p> : null}
        {ready ? <>
          <div className="mx-pool__toggle">
            <div><span>Terminal theme</span><small>Matches app light and dark mode.</small></div>
            <Select value={pinned ? "pinned" : "follow"} disabled={ready.saving}
              onValueChange={(next) => looks.update(next === "follow" ? { themeSource: "follow" } : { themeSource: "pinned" })}>
              <SelectTrigger tone="studio" aria-label="Terminal theme" className="mx-appearance__select"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="follow">Follow app</SelectItem>
                <SelectItem value="pinned">Pinned</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="mx-pool__toggle">
            <div><span>Pin a terminal theme</span><small>Keep one theme in both modes.</small></div>
            <Select value={pinned ? ready.appearance.pinnedThemeId : NOT_PINNED} disabled={ready.saving}
              onValueChange={(next) => looks.update(next === NOT_PINNED ? { themeSource: "follow" } : { themeSource: "pinned", pinnedThemeId: next })}>
              <SelectTrigger tone="studio" aria-label="Pin a terminal theme" className="mx-appearance__select"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NOT_PINNED}>Not pinned</SelectItem>
                {looks.themes.map((theme) => <SelectItem key={theme.id} value={theme.id}>{theme.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="mx-pool__toggle">
            <div><span>Import a terminal theme</span><small>Import from Ghostty, iTerm2, or file.</small></div>
            <Button tone="studio" variant="outline" size="sm" onClick={() => setImporting(true)}>Import…</Button>
          </div>
          <div className="mx-appearance__sources">
            {IMPORT_SOURCES.map((source) => (
              <button key={source} type="button" className="mx-appearance__link" onClick={() => setImporting(true)}>{source}</button>
            ))}
            <button type="button" className="mx-appearance__link" onClick={() => setImporting(true)}><FileText aria-hidden size={13} />From a file…</button>
          </div>
        </> : null}
        {state.status === "loading" ? <p role="status" className="mx-appearance__note mx-appearance__card-note">Loading terminal looks…</p> : null}
      </div>
      {importing ? <ImportThemesDialog onImport={looks.importThemes} onClose={() => setImporting(false)} /> : null}
    </AppearanceSection>
  );
}
