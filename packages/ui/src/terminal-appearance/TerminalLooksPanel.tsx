// Settings · Terminal (Figma 19.1–19.3): theme source, gallery, palette editor,
// import, then font, cursor and behavior. One panel for every surface.
import { useState, type ReactElement } from "react";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { FontCursorBehavior } from "./FontCursorBehavior";
import { ImportThemesDialog, type DetectedThemeSource } from "./ImportThemesDialog";
import { PaletteEditor } from "./PaletteEditor";
import { selectThemePatch } from "./selection";
import { TerminalThemeGallery } from "./TerminalThemeGallery";
import { ThemeSourceGroup } from "./ThemeSourceGroup";
import type { TerminalLooks } from "./use-terminal-looks";

export function TerminalLooksPanel(props: {
  looks: TerminalLooks;
  /** Electron: apps found on this computer; Web shows file import only. */
  detected?: readonly DetectedThemeSource[];
  fonts?: readonly string[];
}): ReactElement | null {
  const { looks } = props;
  const [editing, setEditing] = useState<TerminalTheme | null>(null);
  const [importing, setImporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  if (looks.state.status !== "ready") return null;
  const { appearance } = looks.state;
  const selectedId = looks.look?.id ?? appearance.darkThemeId;

  return (
    <div className="matrix-terminal-looks">
      {looks.state.conflict ? (
        <div role="alert" className="matrix-terminal-looks__conflict">
          <span>Changed on another device</span>
          <button type="button" onClick={() => { void looks.keepMine(); }}>Keep mine</button>
          <button type="button" onClick={() => { void looks.acceptTheirs(); }}>Use theirs</button>
        </div>
      ) : null}
      {looks.state.error ? <div role="status" className="matrix-terminal-looks__error">Couldn't save. Your change is kept here; try again.</div> : null}
      <ThemeSourceGroup appearance={appearance} themes={looks.themes} onChange={looks.update} />
      <TerminalThemeGallery
        themes={looks.themes}
        selectedId={selectedId}
        onImport={() => setImporting(true)}
        onSelect={(themeId) => {
          const theme = looks.themes.find((candidate) => candidate.id === themeId);
          if (theme) looks.update(selectThemePatch(appearance, theme));
        }}
      />
      {importing ? <ImportThemesDialog detected={props.detected} onImport={looks.importThemes} onClose={() => setImporting(false)} /> : null}
      {editing && saveFailed ? <div role="status" className="matrix-terminal-looks__error">Couldn't save this theme. Try again.</div> : null}
      {editing ? (
        <PaletteEditor
          key={editing.id}
          theme={editing}
          saving={saving}
          onCancel={() => setEditing(null)}
          onSave={(save) => {
            setSaving(true);
            setSaveFailed(false);
            void looks.saveTheme(save).then((saved) => {
              setSaving(false);
              if (!saved) { setSaveFailed(true); return; }
              setEditing(null);
              looks.update(selectThemePatch(appearance, saved));
            });
          }}
        />
      ) : (
        <button type="button" className="matrix-terminal-theme-gallery__action matrix-terminal-looks__edit"
          onClick={() => setEditing(looks.themes.find((theme) => theme.id === selectedId) ?? null)}>
          Edit colors
        </button>
      )}
      <FontCursorBehavior appearance={appearance} onChange={looks.update} {...(props.fonts ? { fonts: props.fonts } : {})} />
    </div>
  );
}
