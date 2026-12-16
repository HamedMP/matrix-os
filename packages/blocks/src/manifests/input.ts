/** Input blocks: manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { FormatSchema } from "#blocks/format";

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

/** The six categorical theme colours a colour input offers; it emits the token name, never a raw colour. */
export const COLOR_TOKENS = ["c1", "c2", "c3", "c4", "c5", "c6"] as const;

const InputLabel = z.string().trim().min(1).max(40);

export const colorManifest = blockManifest({
  type: "color",
  version: 1,
  category: "input",
  summary: "A row of the theme's six colours to pick one from.",
  props: z.object({ label: InputLabel.default("Colour"), selected: z.enum(COLOR_TOKENS).optional() }),
  binds: {},
  events: { change: z.object({ color: z.enum(COLOR_TOKENS) }) },
  size: { minSpan: 2, idealSpan: 4, minHeight: 1 },
  use: ["choosing a colour for a space, tag or category"],
  avoid: ["any other choice: use chip or select"],
  examples: [{ prompt: "Let me pick a colour for this space", node: { id: "n_color", type: "color", props: { label: "Space colour" }, actions: { change: { op: "state.set", input: { color: "{{ color }}" } } } } }],
  empty: "No colours",
  a11y: { role: "radiogroup", label: "Colour" },
  copy: ["label"],
});

const Bounds = { min: z.number().min(-1_000_000).max(1_000_000).default(0), max: z.number().min(-1_000_000).max(1_000_000).default(100), step: z.number().positive().max(1_000_000).default(1) };

export const stepperManifest = blockManifest({
  type: "stepper",
  version: 1,
  category: "input",
  summary: "A number with minus and plus buttons, kept between a minimum and a maximum.",
  props: z.object({ label: InputLabel.default("Amount"), ...Bounds }).refine((props) => props.min <= props.max, "min must not exceed max"),
  binds: { value: { kind: "number" } },
  events: { change: z.object({ value: z.number() }) },
  size: { minSpan: 2, idealSpan: 2, minHeight: 1 },
  use: ["small counts, such as servings or seats"],
  avoid: ["a wide range: use slider", "free numbers: use input.text"],
  examples: [{ prompt: "How many servings", node: { id: "n_servings", type: "stepper", props: { label: "Servings", min: 1, max: 12 }, bind: { value: "recipe.servings" }, actions: { change: { op: "state.set", input: { servings: "{{ value }}" } } } } }],
  empty: "No value",
  a11y: { role: "spinbutton", label: "Amount" },
  copy: ["label"],
});

export const inputAreaManifest = blockManifest({
  type: "input.area",
  version: 1,
  category: "input",
  summary: "A labelled multi-line text field for notes and longer answers.",
  props: z.object({ label: InputLabel.default("Note"), placeholder: z.string().max(60).optional(), lines: z.int().min(2).max(12).default(4) }),
  binds: {},
  events: { change: z.object({ value: z.string().max(4000) }) },
  size: { minSpan: 3, idealSpan: 6, minHeight: 2 },
  use: ["a note, a description or a message"],
  avoid: ["one short answer: use input.text"],
  examples: [{ prompt: "A place to write a note", node: { id: "n_body", type: "input.area", props: { label: "Note", placeholder: "Anything to remember" }, actions: { change: { op: "state.set", input: { body: "{{ value }}" } } } } }],
  empty: "No field",
  a11y: { role: "textbox", label: "Text area" },
  copy: ["label", "placeholder"],
});

export const searchManifest = blockManifest({
  type: "search",
  version: 1,
  category: "input",
  summary: "A rounded search box that filters as the owner types and searches on Enter.",
  props: z.object({ label: InputLabel.default("Search"), placeholder: z.string().max(60).optional() }),
  binds: {},
  events: { change: z.object({ value: z.string().max(200) }), submit: z.object({ value: z.string().max(200) }) },
  size: { minSpan: 2, idealSpan: 4, minHeight: 1 },
  use: ["searching a list, table or gallery"],
  avoid: ["a field that is not a search: use input.text"],
  examples: [{ prompt: "Search my recipes", node: { id: "n_find", type: "search", props: { label: "Search recipes" }, actions: { change: { op: "state.set", input: { query: "{{ value }}" } } } } }],
  empty: "No search",
  a11y: { role: "searchbox", label: "Search" },
  copy: ["label", "placeholder"],
});

export const sliderManifest = blockManifest({
  type: "slider",
  version: 1,
  category: "input",
  summary: "A labelled range with its current value shown, formatted.",
  props: z.object({ label: InputLabel.default("Value"), ...Bounds, format: FormatSchema.optional() }).refine((props) => props.min < props.max, "min must be below max"),
  binds: { value: { kind: "number" } },
  events: { change: z.object({ value: z.number() }) },
  size: { minSpan: 3, idealSpan: 4, minHeight: 1 },
  use: ["a limit or amount within a known range, such as a budget"],
  avoid: ["a few whole steps: use stepper"],
  examples: [{ prompt: "Set my grocery budget", node: { id: "n_budget", type: "slider", props: { label: "Budget", min: 0, max: 1000, step: 10, format: "currency:EUR" }, bind: { value: "budget.limit" }, actions: { change: { op: "state.set", input: { limit: "{{ value }}" } } } } }],
  empty: "No value",
  a11y: { role: "slider", label: "Slider" },
  copy: ["label"],
});

export const dateManifest = blockManifest({
  type: "date",
  version: 1,
  category: "input",
  summary: "A month of days to pick one date from, opening on the bound date.",
  props: z.object({ label: InputLabel.default("Date") }),
  binds: { value: { kind: "date" } },
  events: { change: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }) },
  size: { minSpan: 4, idealSpan: 4, minHeight: 4 },
  use: ["picking a due date or a day to plan"],
  avoid: ["seeing what happens on each day: use calendar.month"],
  examples: [{ prompt: "Pick a due date", node: { id: "n_due", type: "date", props: { label: "Due" }, bind: { value: "task.due" }, actions: { change: { op: "state.set", input: { due: "{{ date }}" } } } } }],
  empty: "No date",
  a11y: { role: "grid", label: "Date" },
  copy: ["label"],
});
