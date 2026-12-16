/**
 * Settings inputs (stack F5): switch, checkbox, radio and select. Manifests
 * only; server-safe (no React). The current value is bound data; labels and
 * options are copy in props. An off or unset value is a setting, never the
 * block's empty state.
 */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";

const InputLabel = z.string().trim().min(1).max(40);
const Hint = z.string().max(80).optional();
const Option = z.object({ value: z.string().regex(/^[A-Za-z0-9_.:-]{1,40}$/), label: z.string().trim().min(1).max(40) });
const options = (max: number) =>
  z
    .array(Option)
    .max(max)
    .refine((list) => new Set(list.map((option) => option.value)).size === list.length, "Option values must be unique")
    .default([]);
const Toggle = z.object({ value: z.boolean() });
const Choice = z.object({ value: z.string().max(40) });
const never = () => false;

export const switchManifest = blockManifest({
  type: "switch",
  version: 1,
  category: "input",
  summary: "An on/off switch with a label, for a setting that applies at once.",
  props: z.object({ label: InputLabel.default("Setting"), hint: Hint }),
  binds: { value: { kind: "boolean" } },
  events: { change: Toggle },
  size: { minSpan: 2, idealSpan: 4, minHeight: 1 },
  use: ["turning a feature or a bot on and off"],
  avoid: ["a choice that is saved with a form: use checkbox"],
  examples: [{ prompt: "Turn the morning brief on or off", node: { id: "n_brief", type: "switch", props: { label: "Morning brief" }, bind: { value: "settings.brief" }, actions: { change: { op: "settings.update", input: { brief: "{{ value }}" } } } } }],
  empty: "No setting",
  a11y: { role: "switch", label: "Setting" },
  copy: ["label", "hint"],
  isEmpty: never,
});

export const checkboxManifest = blockManifest({
  type: "checkbox",
  version: 1,
  category: "input",
  summary: "A labelled checkbox for one yes-or-no option.",
  props: z.object({ label: InputLabel.default("Option"), hint: Hint }),
  binds: { value: { kind: "boolean" } },
  events: { change: Toggle },
  size: { minSpan: 2, idealSpan: 4, minHeight: 1 },
  use: ["an option such as including receipts in an export"],
  avoid: ["something that turns on at once: use switch", "one of several: use radio"],
  examples: [{ prompt: "Include receipts", node: { id: "n_receipts", type: "checkbox", props: { label: "Include receipts" }, bind: { value: "state.receipts" }, actions: { change: { op: "state.set", input: { receipts: "{{ value }}" } } } } }],
  empty: "No option",
  a11y: { role: "checkbox", label: "Option" },
  copy: ["label", "hint"],
  isEmpty: never,
});

export const radioManifest = blockManifest({
  type: "radio",
  version: 1,
  category: "input",
  summary: "Two to six options under a label, of which the owner picks one.",
  props: z.object({ label: InputLabel.default("Choose one"), options: options(6) }),
  binds: { value: { kind: "string" } },
  events: { change: Choice },
  size: { minSpan: 2, idealSpan: 4, minHeight: 2 },
  use: ["a few options that should all stay visible, such as how often"],
  avoid: ["more than six options: use select"],
  examples: [{ prompt: "How often to send the report", node: { id: "n_often", type: "radio", props: { label: "How often", options: [{ value: "month", label: "Every month" }, { value: "week", label: "Every week" }] }, bind: { value: "settings.reportEvery" }, actions: { change: { op: "settings.update", input: { reportEvery: "{{ value }}" } } } } }],
  empty: "No options",
  a11y: { role: "radiogroup", label: "Choose one" },
  copy: ["label"],
  isEmpty: never,
});

export const selectManifest = blockManifest({
  type: "select",
  version: 1,
  category: "input",
  summary: "A labelled dropdown to pick one of many options, such as a currency.",
  props: z.object({ label: InputLabel.default("Choose"), options: options(50) }),
  binds: { value: { kind: "string" } },
  events: { change: Choice },
  size: { minSpan: 2, idealSpan: 4, minHeight: 1 },
  use: ["one of many options, such as a currency or a language"],
  avoid: ["a few options to see at once: use radio"],
  examples: [{ prompt: "Pick my currency", node: { id: "n_currency", type: "select", props: { label: "Currency", options: [{ value: "EUR", label: "EUR · Euro" }, { value: "USD", label: "USD · Dollar" }] }, bind: { value: "settings.currency" }, actions: { change: { op: "settings.update", input: { currency: "{{ value }}" } } } } }],
  empty: "No options",
  a11y: { role: "combobox", label: "Choose" },
  copy: ["label"],
  isEmpty: never,
});
