/**
 * Input blocks: button, chip, input.text and form. Real controls with labels
 * and 44 px targets. They only emit their manifest events; what happens next
 * is the view's action (spec → Actions), never code in the block.
 */
import { useId, useState, type CSSProperties, type FormEvent } from "react";
import { z } from "zod/v4";
import { defineBlock } from "../manifest.js";
import { quiet } from "../styles.js";

const control: CSSProperties = {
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

const pressable: CSSProperties = {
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
  manifest: {
    type: "button",
    version: 1,
    category: "input",
    summary: "A button that runs one action when pressed.",
    props: z.object({ label: z.string().trim().min(1).max(32).default("Continue"), variant: z.enum(["primary", "secondary", "quiet"]).default("primary") }),
    binds: {},
    events: { press: z.object({}) },
    size: { minSpan: 1, idealSpan: 2, minHeight: 1 },
    use: ["one clear action, such as New note"],
    avoid: ["choosing between options: use chip or select"],
    examples: [{ prompt: "A button to add an expense", node: { id: "n_add", type: "button", props: { label: "Add expense" }, actions: { press: { op: "view.open", input: { view: "view_01JFA0EX" } } } } }],
    empty: "Nothing to press",
    a11y: { role: "button", label: "Button" },
  },
  Component: ({ props, emit }) => (
    <button type="button" onClick={() => emit("press", {})} style={{ ...pressable, ...VARIANTS[props.variant] }}>
      {props.label}
    </button>
  ),
});

export const chip = defineBlock({
  manifest: {
    type: "chip",
    version: 1,
    category: "input",
    summary: "A small toggle, used as a filter or a tag.",
    props: z.object({ label: z.string().trim().min(1).max(32).default("Filter"), selected: z.boolean().default(false) }),
    binds: {},
    events: { press: z.object({ selected: z.boolean() }) },
    size: { minSpan: 1, idealSpan: 2, minHeight: 1 },
    use: ["filters over a list or chart", "tags"],
    avoid: ["a single action: use button"],
    examples: [{ prompt: "A filter for food", node: { id: "n_food", type: "chip", props: { label: "Food" }, actions: { press: { op: "state.set", input: { category: "Food" } } } } }],
    empty: "No choice",
    a11y: { role: "button", label: "Toggle" },
  },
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
  manifest: {
    type: "input.text",
    version: 1,
    category: "input",
    summary: "A labelled one-line text field.",
    props: z.object({ label: z.string().trim().min(1).max(40).default("Text"), placeholder: z.string().max(60).optional(), kind: z.enum(["text", "search", "email"]).default("text") }),
    binds: {},
    events: { change: z.object({ value: z.string().max(2000) }) },
    size: { minSpan: 2, idealSpan: 4, minHeight: 1 },
    use: ["a search box over a list", "one short answer"],
    avoid: ["several fields at once: use form"],
    examples: [{ prompt: "Search my notes", node: { id: "n_search", type: "input.text", props: { label: "Search notes", kind: "search" }, actions: { change: { op: "state.set", input: { query: "{{ value }}" } } } } }],
    empty: "No field",
    a11y: { role: "textbox", label: "Text field" },
  },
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

const FieldSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,39}$/),
  label: z.string().trim().min(1).max(40),
  kind: z.enum(["text", "number", "email", "date", "area"]).default("text"),
  required: z.boolean().default(false),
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
  manifest: {
    type: "form",
    version: 1,
    category: "input",
    summary: "A few labelled fields and one submit button.",
    props: z.object({
      fields: z.array(FieldSchema).max(12).refine((fields) => new Set(fields.map((field) => field.name)).size === fields.length, "Field names must be unique").default([]),
      submitLabel: z.string().trim().min(1).max(24).default("Save"),
    }),
    binds: {},
    events: { submit: z.object({ values: z.record(z.string(), z.union([z.string(), z.number(), z.null()])) }) },
    size: { minSpan: 3, idealSpan: 6, minHeight: 3 },
    use: ["adding a record to an app's table", "a short settings change"],
    avoid: ["one field: use input.text"],
    examples: [{
      prompt: "A form to add an expense",
      node: { id: "n_new", type: "form", props: { fields: [{ name: "merchant", label: "Merchant", required: true }, { name: "amount", label: "Amount", kind: "number", required: true }], submitLabel: "Add" }, actions: { submit: { op: "db.insert", input: { app: "money", table: "expenses" } } } },
    }],
    empty: "No fields yet",
    a11y: { role: "form", label: "Form" },
  },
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
