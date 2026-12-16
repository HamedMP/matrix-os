/** More data blocks (stack F1): manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { FieldSchema, FormatSchema } from "#blocks/format";
import { MAX_ROWS, ROWS, RowSelect } from "#blocks/manifests/data";

const Copy = z.string().max(40);

export const progressManifest = blockManifest({
  type: "progress",
  version: 1,
  category: "data",
  summary: "Bars showing how far each item is toward its own maximum, such as budgets or goals.",
  props: z.object({
    label: FieldSchema.default("label"),
    value: FieldSchema.default("value"),
    max: FieldSchema.default("max"),
    format: FormatSchema.optional(),
    limit: z.int().min(1).max(12).default(6),
    title: Copy.default(""),
  }),
  binds: { rows: ROWS },
  events: {},
  size: { minSpan: 3, idealSpan: 4, minHeight: 2 },
  use: ["budgets, goals or quotas, each with a value and a maximum"],
  avoid: ["actual against a target with an overrun to show: use chart.bullet", "parts of one whole: use chart.donut"],
  examples: [{ prompt: "How far along my budgets are", node: { id: "n_budgets", type: "progress", props: { label: "name", value: "spent", max: "limit" }, bind: { rows: "budgets" } } }],
  empty: "Nothing to measure yet",
  a11y: { role: "progressbar", label: "Progress" },
  copy: ["title"],
});

export const listRichManifest = blockManifest({
  type: "list.rich",
  version: 1,
  category: "data",
  summary: "A list of people or threads, each with an avatar, two lines and a detail on the right.",
  props: z.object({
    primary: FieldSchema.default("title"),
    secondary: FieldSchema.optional(),
    meta: FieldSchema.optional(),
    metaFormat: FormatSchema.optional(),
    avatar: FieldSchema.optional(),
    max: z.int().min(1).max(MAX_ROWS).default(50),
    label: z.string().max(60).default(""),
  }),
  binds: { rows: ROWS },
  events: { rowSelect: RowSelect },
  size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
  use: ["messages, contacts or anything with a person attached"],
  avoid: ["plain records with no person: use list"],
  examples: [{ prompt: "Who wrote to me today", node: { id: "n_people", type: "list.rich", props: { primary: "from", secondary: "preview", meta: "at", metaFormat: "ago" }, bind: { rows: "messages | sort:-at | limit:10" } } }],
  empty: "Nobody here yet",
  a11y: { role: "list", label: "List" },
  copy: ["label"],
});

const BoardColumn = z.object({ value: z.string().min(1).max(40), label: Copy });

export const boardManifest = blockManifest({
  type: "board",
  version: 1,
  category: "data",
  summary: "Cards in columns by a field such as status, each column with its count.",
  props: z.object({
    column: FieldSchema.default("status"),
    columns: z.array(BoardColumn).max(8).default([]),
    title: FieldSchema.default("title"),
    subtitle: FieldSchema.optional(),
    max: z.int().min(1).max(MAX_ROWS).default(50),
    label: z.string().max(60).default(""),
  }),
  binds: { rows: ROWS },
  events: { cardSelect: RowSelect },
  size: { minSpan: 6, idealSpan: 8, minHeight: 4 },
  use: ["tasks or work moving through stages"],
  avoid: ["records without stages: use list or table"],
  examples: [{
    prompt: "My tasks as a board",
    node: { id: "n_board", type: "board", props: { column: "status", columns: [{ value: "todo", label: "To do" }, { value: "doing", label: "Doing" }, { value: "done", label: "Done" }] }, bind: { rows: "tasks" } },
  }],
  empty: "No cards yet",
  a11y: { role: "region", label: "Board" },
  copy: ["label"],
});

export const galleryManifest = blockManifest({
  type: "gallery",
  version: 1,
  category: "data",
  summary: "A grid of picture tiles with a title and a caption under each.",
  props: z.object({
    title: FieldSchema.default("title"),
    caption: FieldSchema.optional(),
    captionFormat: FormatSchema.optional(),
    image: FieldSchema.default("image"),
    max: z.int().min(1).max(60).default(24),
    label: z.string().max(60).default(""),
  }),
  binds: { rows: ROWS },
  events: { itemSelect: RowSelect },
  size: { minSpan: 4, idealSpan: 8, minHeight: 3 },
  use: ["recipes, photos, places or anything with a picture"],
  avoid: ["records without pictures: use list"],
  examples: [{ prompt: "My recipes as pictures", node: { id: "n_recipes", type: "gallery", props: { caption: "minutes", captionFormat: "number" }, bind: { rows: "recipes" } } }],
  empty: "No pictures yet",
  a11y: { role: "list", label: "Gallery" },
  copy: ["label"],
});

export const noteManifest = blockManifest({
  type: "note",
  version: 1,
  category: "data",
  summary: "A short note in large type, with @mentions marked and tags below.",
  props: z.object({ label: Copy.default("") }),
  binds: { text: { kind: "string" }, tags: { kind: "rows", of: { kind: "string" } } },
  events: {},
  size: { minSpan: 3, idealSpan: 4, minHeight: 2 },
  use: ["a pinned note or reminder"],
  avoid: ["a heading or a caption: use text"],
  examples: [{ prompt: "Pin my latest note", node: { id: "n_note", type: "note", props: { label: "note" }, bind: { text: "notes | last | pick:body", tags: "notes | last | pick:tags" } } }],
  empty: "No note yet",
  a11y: { role: "note", label: "Note" },
  copy: ["label"],
  isEmpty: (data) => typeof data.text !== "string" || data.text.trim() === "",
});

export const avatarStackManifest = blockManifest({
  type: "avatar.stack",
  version: 1,
  category: "data",
  summary: "Overlapping avatars of a few people, with how many more there are.",
  props: z.object({ name: FieldSchema.default("name"), max: z.int().min(1).max(8).default(4), label: Copy.default("") }),
  binds: { people: ROWS },
  events: {},
  size: { minSpan: 2, idealSpan: 3, minHeight: 1 },
  use: ["who is here, editing or invited"],
  avoid: ["details about each person: use list.rich"],
  examples: [{ prompt: "Who is editing this", node: { id: "n_here", type: "avatar.stack", props: { label: "editing now" }, bind: { people: "presence" } } }],
  empty: "Nobody here",
  a11y: { role: "group", label: "People" },
  copy: ["label"],
});
