// Settings · Terminal · Font, cursor & behavior (spec 2772 T5; Figma 19.2 3113:58316).
// Every change applies to open terminals at once (through the appearance hook).
import { useState, type ReactElement } from "react";
import { TerminalAppearancePatchSchema, type TerminalAppearance, type TerminalAppearancePatch } from "@matrix-os/contracts/terminal-appearance";

/** Web offers a curated list plus free text (T5); Electron may pass installed fonts instead. */
export const CURATED_TERMINAL_FONTS = ["Geist Mono", "JetBrains Mono", "Fira Code", "Berkeley Mono", "MesloLGS NF", "SF Mono", "Menlo"];
const LIGATURE_SAMPLE = "=> -> != === <= >= :: |> <|>";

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

function Toggle(props: { label: string; checked: boolean; onChange(checked: boolean): void }): ReactElement {
  return <input type="checkbox" role="switch" aria-label={props.label} checked={props.checked} onChange={(event) => props.onChange(event.target.checked)} />;
}

export function FontCursorBehavior(props: {
  appearance: TerminalAppearance;
  onChange(patch: TerminalAppearancePatch): void;
  fonts?: readonly string[];
}): ReactElement {
  const { appearance } = props;
  const fonts = props.fonts ?? CURATED_TERMINAL_FONTS;
  const custom = !fonts.includes(appearance.font.family);
  const [draftFamily, setDraftFamily] = useState(custom ? appearance.font.family : "");
  /** Only valid values are sent; an invalid draft stays in the field. */
  const send = (patch: TerminalAppearancePatch) => {
    if (TerminalAppearancePatchSchema.safeParse(patch).success) props.onChange(patch);
  };
  const number = (value: string) => Number.parseFloat(value);

  return (
    <div className="matrix-terminal-settings-card" role="group" aria-label="Font, cursor and behavior">
      <div className="matrix-terminal-ligature-preview" style={{ fontFamily: `"${appearance.font.family}", ui-monospace, monospace`, fontVariantLigatures: appearance.font.ligatures ? "normal" : "none", fontSize: appearance.font.size, lineHeight: appearance.font.lineHeight }}>
        {LIGATURE_SAMPLE}
      </div>
      <Row label="Font family">
        <span className="matrix-terminal-font-family">
          <select aria-label="Font family" value={custom ? "__custom__" : appearance.font.family}
            onChange={(event) => { if (event.target.value !== "__custom__") send({ font: { family: event.target.value } }); }}>
            {fonts.map((font) => <option key={font} value={font}>{font}</option>)}
            <option value="__custom__">Other…</option>
          </select>
          <input aria-label="Other font family" placeholder="Font name" value={draftFamily} maxLength={64}
            onChange={(event) => setDraftFamily(event.target.value)}
            onBlur={() => { if (draftFamily.trim()) send({ font: { family: draftFamily.trim() } }); }} />
        </span>
      </Row>
      <Row label="Size" hint="9–32 px">
        <input type="number" aria-label="Font size" min={9} max={32} step={1} value={appearance.font.size}
          onChange={(event) => send({ font: { size: number(event.target.value) } })} />
      </Row>
      <Row label="Line height" hint="1.0–2.0">
        <input type="number" aria-label="Line height" min={1} max={2} step={0.05} value={appearance.font.lineHeight}
          onChange={(event) => send({ font: { lineHeight: number(event.target.value) } })} />
      </Row>
      <Row label="Ligatures"><Toggle label="Ligatures" checked={appearance.font.ligatures} onChange={(ligatures) => send({ font: { ligatures } })} /></Row>
      <Row label="Cursor">
        <Segmented label="Cursor style" value={appearance.cursor.style} onChange={(style) => send({ cursor: { style } })}
          options={[{ value: "bar", label: "Bar" }, { value: "block", label: "Block" }, { value: "underline", label: "Underline" }]} />
      </Row>
      <Row label="Cursor blink"><Toggle label="Cursor blink" checked={appearance.cursor.blink} onChange={(blink) => send({ cursor: { blink } })} /></Row>
      <Row label="Padding" hint="0–32 px">
        <input type="number" aria-label="Padding" min={0} max={32} step={1} value={appearance.padding}
          onChange={(event) => send({ padding: number(event.target.value) })} />
      </Row>
      <Row label="Bell">
        <Segmented label="Bell" value={appearance.bell} onChange={(bell) => send({ bell })}
          options={[{ value: "off", label: "Off" }, { value: "visual", label: "Visual flash" }, { value: "sound", label: "Sound" }]} />
      </Row>
      <Row label="Scrollback" hint="1,000–50,000 lines">
        <input type="number" aria-label="Scrollback lines" min={1000} max={50000} step={1000} value={appearance.scrollbackLines}
          onChange={(event) => send({ scrollbackLines: number(event.target.value) })} />
      </Row>
      <Row label="Option as Meta"><Toggle label="Option as Meta" checked={appearance.optionAsMeta} onChange={(optionAsMeta) => send({ optionAsMeta })} /></Row>
    </div>
  );
}
