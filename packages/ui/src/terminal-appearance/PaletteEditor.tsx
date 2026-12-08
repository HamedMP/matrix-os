// The palette editor (spec 2772 T6; Figma 19.3 3113:58692): 16 ANSI colours plus
// background, foreground, cursor and selection, with the foreground/background
// contrast as "N : 1 · passes/fails" (pass at 4.5:1, warning under 3:1).
// Editing a built-in saves "<name> (copy)"; a user theme saves in place.
import { useState, type ReactElement } from "react";
import { TERMINAL_ANSI_KEYS, type TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { contrastVerdict } from "@matrix-os/terminal-themes";
import { ColorField } from "./ColorField";
import type { TerminalThemeDraft } from "./themes-client";

const ANSI_LABELS: Record<(typeof TERMINAL_ANSI_KEYS)[number], string> = {
  black: "Black", red: "Red", green: "Green", yellow: "Yellow", blue: "Blue", magenta: "Magenta", cyan: "Cyan", white: "White",
  brightBlack: "Bright black", brightRed: "Bright red", brightGreen: "Bright green", brightYellow: "Bright yellow",
  brightBlue: "Bright blue", brightMagenta: "Bright magenta", brightCyan: "Bright cyan", brightWhite: "Bright white",
};

export type PaletteSave =
  | { kind: "create"; draft: TerminalThemeDraft }
  | { kind: "update"; id: string; draft: TerminalThemeDraft };

export function paletteDraft(theme: TerminalTheme): TerminalThemeDraft {
  const { id: _id, source, ...rest } = theme;
  const editable = source === "user" || source === "imported";
  return { ...rest, name: editable ? theme.name : `${theme.name} (copy)`.slice(0, 64), source: source === "imported" ? "imported" : "user" };
}

export function PaletteEditor(props: { theme: TerminalTheme; onSave(save: PaletteSave): void; onCancel(): void; saving?: boolean }): ReactElement {
  const [draft, setDraft] = useState<TerminalThemeDraft>(() => paletteDraft(props.theme));
  const verdict = contrastVerdict(draft.foreground, draft.background);
  const copy = props.theme.source === "builtin" || props.theme.source === "plugin";
  const set = (patch: Partial<TerminalThemeDraft>) => setDraft((current) => ({ ...current, ...patch }));

  return (
    <section className="matrix-terminal-palette-editor" aria-label="Edit colors">
      <label className="matrix-terminal-settings-row">
        <span className="matrix-terminal-settings-row__label">Name</span>
        <input aria-label="Theme name" value={draft.name} maxLength={64} onChange={(event) => set({ name: event.target.value })} />
      </label>
      <div className="matrix-terminal-palette-editor__grid">
        <ColorField label="Background" value={draft.background} onChange={(background) => set({ background })} />
        <ColorField label="Foreground" value={draft.foreground} onChange={(foreground) => set({ foreground })} />
        <ColorField label="Cursor" value={draft.cursor} onChange={(cursor) => set({ cursor })} />
        <ColorField label="Selection" value={draft.selection} onChange={(selection) => set({ selection })} />
        {TERMINAL_ANSI_KEYS.map((key) => (
          <ColorField key={key} label={ANSI_LABELS[key]} value={draft.palette[key]}
            onChange={(value) => set({ palette: { ...draft.palette, [key]: value } })} />
        ))}
      </div>
      <div className="matrix-terminal-palette-editor__contrast" data-passes={verdict.passes ? "true" : "false"} role="status">
        Contrast {verdict.label}
        {verdict.warn ? <span> · Text may be hard to read</span> : null}
      </div>
      <div className="matrix-terminal-palette-editor__actions">
        <button type="button" onClick={props.onCancel}>Cancel</button>
        <button type="button" disabled={props.saving || draft.name.trim() === ""}
          onClick={() => props.onSave(copy ? { kind: "create", draft } : { kind: "update", id: props.theme.id, draft })}>
          {copy ? "Save as copy" : "Save"}
        </button>
      </div>
    </section>
  );
}
