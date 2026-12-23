/** Input blocks: manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";

export const FieldSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,39}$/),
  label: z.string().trim().min(1).max(40),
  kind: z.enum(["text", "number", "email", "date", "area"]).default("text"),
  required: z.boolean().default(false),
});

export const buttonManifest = blockManifest({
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
    copy: ["label"],
  });

export const chipManifest = blockManifest({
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
    copy: ["label"],
  });

export const inputTextManifest = blockManifest({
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
    copy: ["label", "placeholder"],
  });

export const formManifest = blockManifest({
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
    copy: ["submitLabel"],
  });
