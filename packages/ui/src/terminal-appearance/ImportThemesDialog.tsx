// "Import a terminal theme" (spec 2772 T7, T8; Figma 19.3 3113:58692). Web offers
// "From a file…"; Electron also lists detected apps (Ghostty, iTerm2, Terminal)
// with their counts and paths. Files are parsed here with the shared pure
// parsers; the server re-validates every theme.
import { useState, type ChangeEvent, type ReactElement } from "react";
import { MAX_IMPORT_FILE_BYTES, parseThemeFile, type ImportedTheme, type ThemeFileResult } from "@matrix-os/terminal-themes";

const MAX_FILES = 200;
const REASON_COPY: Record<string, string> = {
  too_large: "file is larger than 1 MB",
  unsupported: "not a theme file this importer reads",
  invalid: "colours could not be read",
  unsafe: "file uses features the importer refuses",
};

/** An app found on this Mac (Electron only). */
export interface DetectedThemeSource {
  app: "ghostty" | "iterm2" | "terminal-app";
  label: string;
  path: string;
  themes: ImportedTheme[];
  skipped: Array<{ name: string; reason: string }>;
}

export interface ImportOutcome {
  imported: number;
  skipped: Array<{ index?: number; name: string; reason: string }>;
}

export function ImportThemesDialog(props: {
  detected?: readonly DetectedThemeSource[];
  onImport(themes: ImportedTheme[]): Promise<ImportOutcome>;
  onClose(): void;
}): ReactElement {
  const [files, setFiles] = useState<ThemeFileResult[]>([]);
  const [importedDetected, setImportedDetected] = useState<ImportedTheme[]>([]);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const completed = new Set(importedDetected);
  const detectedSources = (props.detected ?? []).map((source) => ({
    ...source, themes: source.themes.filter((theme) => !completed.has(theme)),
  }));
  const detectedThemes = detectedSources.flatMap((source) => source.themes);
  const fileThemes = files.flatMap((file) => (file.ok ? [file.theme] : []));
  const themes = [...detectedThemes, ...fileThemes];

  const onFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []).slice(0, MAX_FILES);
    const results: ThemeFileResult[] = [];
    for (const file of picked) {
      // Size is checked before the file is read.
      if (file.size > MAX_IMPORT_FILE_BYTES) { results.push({ ok: false, fileName: file.name, reason: "too_large" }); continue; }
      results.push(parseThemeFile(file.name, await file.text()));
    }
    setFiles(results);
    setOutcome(null);
  };

  const importSelected = async () => {
    setBusy(true);
    try {
      const result = await props.onImport(themes);
      setOutcome(result);
      if (result.imported !== themes.length - result.skipped.length) return;
      // A newer gateway identifies the exact submission. With an older gateway
      // keep ambiguous same-name entries available instead of losing a failed file.
      const imported = new Set(themes.filter((theme, index) => !result.skipped.some((entry) =>
        entry.index === undefined ? entry.name === theme.name : entry.index === index,
      )));
      setFiles((current) => current.filter((file) => !file.ok || !imported.has(file.theme)));
      setImportedDetected((current) => [...current, ...detectedThemes.filter((theme) => imported.has(theme))]);
    } catch (error: unknown) {
      console.warn("[terminal-appearance] theme import failed", error instanceof Error ? error.name : "unknown_error");
      setOutcome({ imported: 0, skipped: themes.map((theme) => ({ name: theme.name, reason: "unavailable" })) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="dialog" aria-label="Import a terminal theme" className="matrix-terminal-import">
      <div className="matrix-terminal-import__title">Import a terminal theme</div>
      {detectedSources.map((source) => (
        <div key={source.app} className="matrix-terminal-import__source">
          <span>{source.label} · {source.themes.length} {source.themes.length === 1 ? "theme" : "themes"} · {source.path}</span>
          {source.themes.length > 0 ? <span className="matrix-terminal-theme-card__badge">Found</span> : null}
        </div>
      ))}
      <label className="matrix-terminal-import__source">
        <span>From a file… (.itermcolors, Ghostty theme, Base16 YAML)</span>
        <input type="file" multiple aria-label="Choose theme files" accept=".itermcolors,.yaml,.yml,.conf,text/plain" disabled={busy} onChange={(event) => { void onFiles(event); }} />
      </label>
      {files.length > 0 ? (
        <ul className="matrix-terminal-import__files" aria-label="Files">
          {files.map((file) => (
            <li key={file.fileName} data-ok={file.ok ? "true" : "false"}>
              {file.fileName} · {file.ok ? file.theme.name : `skipped: ${REASON_COPY[file.reason] ?? file.reason}`}
            </li>
          ))}
        </ul>
      ) : null}
      {outcome ? (
        <div role="status" className="matrix-terminal-import__outcome">
          Imported {outcome.imported} {outcome.imported === 1 ? "theme" : "themes"}
          {outcome.skipped.length > 0 ? ` · skipped ${outcome.skipped.map((entry) => `${entry.name} (${entry.reason === "theme_limit_reached" ? "theme limit reached" : entry.reason})`).join(", ")}` : ""}
        </div>
      ) : null}
      <div className="matrix-terminal-palette-editor__actions">
        <button type="button" onClick={props.onClose}>Close</button>
        <button
          type="button"
          disabled={themes.length === 0 || busy}
          onClick={() => { void importSelected(); }}
        >
          Import {themes.length} {themes.length === 1 ? "theme" : "themes"}
        </button>
      </div>
    </div>
  );
}
