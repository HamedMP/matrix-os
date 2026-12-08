// One colour in the palette editor: a swatch picker and its #rrggbb text.
import { useState, type ReactElement } from "react";

const HEX = /^#[0-9a-fA-F]{6}$/;

export function ColorField(props: { label: string; value: string; onChange(value: string): void }): ReactElement {
  const [draft, setDraft] = useState(props.value);
  const [synced, setSynced] = useState(props.value);
  if (synced !== props.value) { setSynced(props.value); setDraft(props.value); }
  return (
    <div className="matrix-terminal-color-field">
      <input type="color" aria-label={`${props.label} swatch`} value={props.value} onChange={(event) => props.onChange(event.target.value.toUpperCase())} />
      <span className="matrix-terminal-color-field__label">{props.label}</span>
      <input
        type="text"
        aria-label={props.label}
        aria-invalid={!HEX.test(draft)}
        value={draft}
        maxLength={7}
        onChange={(event) => {
          setDraft(event.target.value);
          if (HEX.test(event.target.value)) props.onChange(event.target.value.toUpperCase());
        }}
      />
    </div>
  );
}
