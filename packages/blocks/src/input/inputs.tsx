/**
 * Input blocks: button, chip, input.text and form. Real controls with labels
 * and 44 px targets. They only emit their manifest events; what happens next
 * is the view's action (spec → Actions), never code in the block.
 */
import { useId, useState, type CSSProperties, type FormEvent } from "react";
import { z } from "zod/v4";
import { buttonManifest, chipManifest, inputTextManifest, formManifest, type FieldSchema } from "../manifests/input.js";
import { defineBlock } from "../manifest.js";
import { quiet } from "../styles.js";

export const control: CSSProperties = {
  minHeight: 44,
  width: "100%",
  boxSizing: "border-box",
  padding: "0 calc(var(--space) * 1.75)",
  borderRadius: "var(--r2)",
  border: "1px solid var(--ln2)",
  background: "var(--s1)",
  color: "var(--tx)",
  font: "inherit",
  fontSize: 15,
};

const VARIANTS: Record<"primary" | "secondary" | "quiet", CSSProperties> = {
  primary: { background: "var(--tx)", color: "var(--bg)", border: 0 },
  secondary: { background: "var(--s3)", color: "var(--tx)", border: 0 },
  quiet: { background: "transparent", color: "var(--tx)", border: "1px solid var(--ln2)" },
};

export const pressable: CSSProperties = {
  minHeight: 44,
  padding: "0 calc(var(--space) * 2.25)",
  borderRadius: "var(--r2)",
  font: "inherit",
  fontSize: 14,
  fontWeight: 500,
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
};

export const button = defineBlock({
  manifest: buttonManifest,
  Component: ({ props, emit }) => (
    <button type="button" onClick={() => emit("press", {})} style={{ ...pressable, ...VARIANTS[props.variant] }}>
      {props.label}
    </button>
  ),
});

export const chip = defineBlock({
  manifest: chipManifest,
  Component: ({ props, emit }) => (
    <button
      type="button"
      aria-pressed={props.selected}
      onClick={() => emit("press", { selected: !props.selected })}
      style={{ ...pressable, borderRadius: 22, fontWeight: 400, border: "1px solid var(--ln2)", background: props.selected ? "var(--tx)" : "transparent", color: props.selected ? "var(--bg)" : "var(--tx)" }}
    >
      {props.label}
    </button>
  ),
});

export const inputText = defineBlock({
  manifest: inputTextManifest,
  Component: ({ props, emit }) => {
    const id = useId();
    return (
      <div style={{ display: "grid", gap: 6 }}>
        <label htmlFor={id} style={quiet}>{props.label}</label>
        <input id={id} type={props.kind} placeholder={props.placeholder} maxLength={2000} onChange={(event) => emit("change", { value: event.target.value })} style={control} />
      </div>
    );
  },
});

type FormField = z.infer<typeof FieldSchema>;

function readValues(form: HTMLFormElement, fields: FormField[]): Record<string, string | number | null> {
  const raw = new FormData(form);
  const values: Record<string, string | number | null> = {};
  for (const field of fields) {
    const value = String(raw.get(field.name) ?? "").slice(0, 2000);
    values[field.name] = field.kind === "number" ? (value.trim() === "" || Number.isNaN(Number(value)) ? null : Number(value)) : value;
  }
  return values;
}

export const form = defineBlock({
  manifest: formManifest,
  Component: ({ props, emit }) => {
    const id = useId();
    const [missing, setMissing] = useState<string | null>(null);
    const submit = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const values = readValues(event.currentTarget, props.fields);
      const empty = props.fields.find((field) => field.required && (values[field.name] === null || values[field.name] === ""));
      if (empty) {
        setMissing(empty.label);
        return;
      }
      setMissing(null);
      emit("submit", { values });
    };
    return (
      <form aria-label="Form" noValidate onSubmit={submit} style={{ display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        {props.fields.map((field) => {
          const fieldId = `${id}-${field.name}`;
          const invalid = missing === field.label;
          return (
            <div key={field.name} style={{ display: "grid", gap: 6 }}>
              <label htmlFor={fieldId} style={quiet}>{field.label}</label>
              {field.kind === "area" ? (
                <textarea id={fieldId} name={field.name} required={field.required} aria-invalid={invalid || undefined} maxLength={2000} style={{ ...control, minHeight: 96, padding: "calc(var(--space) * 1.25) calc(var(--space) * 1.75)" }} />
              ) : (
                <input id={fieldId} name={field.name} type={field.kind} required={field.required} aria-invalid={invalid || undefined} maxLength={2000} style={control} />
              )}
            </div>
          );
        })}
        {missing ? <p role="alert" style={{ ...quiet, color: "var(--er)" }}>{`${missing} is needed`}</p> : null}
        <button type="submit" style={{ ...pressable, ...VARIANTS.primary, justifySelf: "start" }}>{props.submitLabel}</button>
      </form>
    );
  },
});
