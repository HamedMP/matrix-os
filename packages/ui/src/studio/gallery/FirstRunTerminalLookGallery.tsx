import { useState } from "react";
import { BUILTIN_TERMINAL_THEMES, terminalThemeCatalog } from "@matrix-os/terminal-themes";
import { Button } from "../../Button.js";
import { FirstRunTerminalLook, type FirstRunLookSelection } from "../../terminal-appearance/FirstRunTerminalLook.js";
import { ImportThemesDialog, type DetectedThemeSource } from "../../terminal-appearance/ImportThemesDialog.js";
import { TerminalThemeSample } from "../../terminal-appearance/ThemeCard.js";

const catalog = terminalThemeCatalog();
const ghostty: DetectedThemeSource = {
  app: "ghostty", label: "Ghostty", path: "~/.config/ghostty/themes", skipped: [],
  themes: BUILTIN_TERMINAL_THEMES.slice(0, 3).map(look => ({ ...look, source: "imported" })),
};

/** 19.4 starts with local fixture themes. The preview does not read or write host preferences. */
export function FirstRunTerminalLookGallery() {
  const [selection, setSelection] = useState<FirstRunLookSelection>({ themeId: "matrix-night", followAppTheme: true });
  const [completed, setCompleted] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importedNames, setImportedNames] = useState<readonly string[]>([]);
  const pending = ghostty.themes.filter(theme => !importedNames.includes(theme.name));
  return (
    <section className="st-first-terminal-look-stage" aria-label="Set up terminal appearance">
      {completed ? <>
        <TerminalThemeSample theme={catalog.get(selection.themeId)!} lines="preview" />
        <Button tone="studio" variant="outline" onClick={() => setCompleted(false)}>Change terminal look</Button>
      </> : <FirstRunTerminalLook initialThemeId={selection.themeId} initialFollowAppTheme={selection.followAppTheme}
        importedCount={importOpen ? 0 : importedNames.length}
        detected={[{ app: ghostty.app, label: ghostty.label, count: pending.length }]} onImport={() => setImportOpen(true)}
        onContinue={next => { setSelection(next); setCompleted(true); }} onSkip={() => setCompleted(true)} />}
      {importOpen && <ImportThemesDialog detected={[{ ...ghostty, themes: pending }]} onClose={() => setImportOpen(false)}
        onImport={async themes => {
          const names = [...new Set(themes.map(theme => theme.name))].filter(name => !importedNames.includes(name));
          setImportedNames(previous => [...previous, ...names]);
          return { imported: names.length, skipped: [] };
        }} />}
    </section>
  );
}
