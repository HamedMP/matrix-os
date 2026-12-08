// Settings · Terminal · Font, cursor & behavior (spec 2772 T5; Figma 19.2 3113:58316).
// Every change applies to open terminals at once (through the appearance hook).
import { useState, type ReactElement } from "react";
import { TerminalAppearancePatchSchema, type TerminalAppearance, type TerminalAppearancePatch } from "@matrix-os/contracts/terminal-appearance";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select";
import { Switch } from "../Switch";

/** Web offers a curated list plus free text (T5); Electron may pass installed fonts instead. */
export const CURATED_TERMINAL_FONTS = ["Geist Mono", "JetBrains Mono", "Fira Code", "Berkeley Mono", "MesloLGS NF", "SF Mono", "Menlo"];
const LIGATURE_SAMPLE = "=> -> != === <= >= :: |> <|>";
const CUSTOM_FONT = "__custom__";

function Row(props: { label: string; hint?: string; children: ReactElement }): ReactElement {
  return (
    <div className="matrix-terminal-settings-row">
      <span className="matrix-terminal-settings-row__label">
        {props.label}
        {props.hint ? <span className="matrix-terminal-settings-row__hint">{props.hint}</span> : null}
      </span>
      {props.children}
    </div>
  );
}

function Segmented<T extends string>(props: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange(value: T): void }): ReactElement {
  return (
    <div role="radiogroup" aria-label={props.label} className="matrix-terminal-segmented">
      {props.options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={props.value === option.value} onClick={() => props.onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A number input that keeps what the user types: a valid value applies at once,
 * an unfinished one ("2" on the way to "20", or an empty field) stays in the
 * field until it is complete. Leaving the field shows the saved value again.
 */
function NumberField(props: {
  label: string; min: number; max: number; step: number; value: number;
  onValue(value: number): void;
}): ReactElement {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input type="number" aria-label={props.label} min={props.min} max={props.max} step={props.step}
      value={draft ?? String(props.value)}
      onChange={(event) => {
        setDraft(event.target.value);
        const value = Number.parseFloat(event.target.value);
        if (Number.isFinite(value)) props.onValue(value);
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === "Escape") setDraft(null); }} />
  );
}

function Toggle(props: { label: string; checked: boolean; onChange(checked: boolean): void }): ReactElement {
  return <Switch aria-label={props.label} checked={props.checked} onCheckedChange={props.onChange} />;
}

export function FontCursorBehavior(props: {
  appearance: TerminalAppearance;
  onChange(patch: TerminalAppearancePatch): void;
  fonts?: readonly string[];
}): ReactElement {
  const { appearance } = props;
  const fonts = props.fonts ?? CURATED_TERMINAL_FONTS;
  const custom = !fonts.includes(appearance.font.family);
  // null while not editing: the field then shows the saved custom font, or nothing for a listed one.
  const [draftFamily, setDraftFamily] = useState<string | null>(null);
  /** Only valid values are sent; an invalid draft stays in the field. */
  const send = (patch: TerminalAppearancePatch): boolean => {
    if (!TerminalAppearancePatchSchema.safeParse(patch).success) return false;
    props.onChange(patch);
    return true;
  };
  const commitFamily = () => {
    if (draftFamily === null) return;
    const family = draftFamily.trim();
    // Only a real edit saves; an invalid one stays in the field to fix.
    if (!family || family === appearance.font.family || send({ font: { family } })) setDraftFamily(null);
  };

  return (
    <div className="matrix-terminal-settings-card" role="group" aria-label="Font, cursor and behavior">
      <div className="matrix-terminal-ligature-preview" style={{ fontFamily: `"${appearance.font.family}", ui-monospace, monospace`, fontVariantLigatures: appearance.font.ligatures ? "normal" : "none", fontSize: appearance.font.size, lineHeight: appearance.font.lineHeight }}>
        {LIGATURE_SAMPLE}
      </div>
      <Row label="Font family">
        <span className="matrix-terminal-font-family">
          <Select value={custom ? CUSTOM_FONT : appearance.font.family}
            onValueChange={(value) => { if (value !== CUSTOM_FONT && send({ font: { family: value } })) setDraftFamily(null); }}>
            <SelectTrigger aria-label="Font family" size="sm" className="matrix-terminal-select"><SelectValue /></SelectTrigger>
            <SelectContent position="popper">
              {fonts.map((font) => <SelectItem key={font} value={font}>{font}</SelectItem>)}
              <SelectItem value={CUSTOM_FONT}>Other…</SelectItem>
            </SelectContent>
          </Select>
          <input aria-label="Other font family" placeholder="Font name" value={draftFamily ?? (custom ? appearance.font.family : "")} maxLength={64}
            onChange={(event) => setDraftFamily(event.target.value)}
            onBlur={commitFamily}
            onKeyDown={(event) => { if (event.key === "Enter") commitFamily(); }} />
        </span>
      </Row>
      <Row label="Size" hint="9–32 px">
        <NumberField label="Font size" min={9} max={32} step={1} value={appearance.font.size} onValue={(size) => send({ font: { size } })} />
      </Row>
      <Row label="Line height" hint="1.0–2.0">
        <NumberField label="Line height" min={1} max={2} step={0.05} value={appearance.font.lineHeight} onValue={(lineHeight) => send({ font: { lineHeight } })} />
      </Row>
      <Row label="Ligatures"><Toggle label="Ligatures" checked={appearance.font.ligatures} onChange={(ligatures) => send({ font: { ligatures } })} /></Row>
      <Row label="Cursor">
        <Segmented label="Cursor style" value={appearance.cursor.style} onChange={(style) => send({ cursor: { style } })}
          options={[{ value: "bar", label: "Bar" }, { value: "block", label: "Block" }, { value: "underline", label: "Underline" }]} />
      </Row>
      <Row label="Cursor blink"><Toggle label="Cursor blink" checked={appearance.cursor.blink} onChange={(blink) => send({ cursor: { blink } })} /></Row>
      <Row label="Padding" hint="0–32 px">
        <NumberField label="Padding" min={0} max={32} step={1} value={appearance.padding} onValue={(padding) => send({ padding })} />
      </Row>
      <Row label="Bell">
        <Segmented label="Bell" value={appearance.bell} onChange={(bell) => send({ bell })}
          options={[{ value: "off", label: "Off" }, { value: "visual", label: "Visual flash" }, { value: "sound", label: "Sound" }]} />
      </Row>
      <Row label="Scrollback" hint="1,000–50,000 lines">
        <NumberField label="Scrollback lines" min={1000} max={50000} step={1000} value={appearance.scrollbackLines} onValue={(scrollbackLines) => send({ scrollbackLines })} />
      </Row>
      <Row label="Option as Meta"><Toggle label="Option as Meta" checked={appearance.optionAsMeta} onChange={(optionAsMeta) => send({ optionAsMeta })} /></Row>
    </div>
  );
}
