/** Data blocks: manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { STATUS_STATES } from "@matrix-os/contracts/blackboard";
import { blockManifest } from "#blocks/manifest";
import { FieldSchema, FormatSchema } from "#blocks/format";

export const StatProps = z.object({ label: z.string().max(40).default(""), format: FormatSchema.optional(), caption: z.string().max(60).optional() });

export const ROWS = { kind: "rows", of: { kind: "any" } } as const;

export const RowSelect = z.object({ row: z.record(z.string(), z.unknown()) });

export const MAX_ROWS = 200;

export const ColumnSchema = z.object({
  field: FieldSchema,
  label: z.string().max(40).optional(),
  format: FormatSchema.optional(),
  align: z.enum(["start", "end"]).default("start"),
});

export const StatusSchema = z.enum(STATUS_STATES);

export const statManifest = blockManifest({
    type: "stat",
    version: 1,
    category: "data",
    summary: "One figure with a label, such as a total or a count.",
    props: StatProps,
    binds: { value: { kind: "any" } },
    events: {},
    size: { minSpan: 2, idealSpan: 3, minHeight: 2 },
    use: ["a single total, count or status figure"],
    avoid: ["a figure with history: use stat.trend", "more than four figures in a row: use keyvalue"],
    examples: [{ prompt: "How many agents are running", node: { id: "n_running", type: "stat", props: { label: "Agents running" }, bind: { value: "agents | filter:status=working | count" } } }],
    empty: "No figure yet",
    a11y: { role: "group", label: "Figure" },
    copy: ["label", "caption"],
  });

export const statTrendManifest = blockManifest({
    type: "stat.trend",
    version: 1,
    category: "data",
    summary: "A figure with a small line of its recent history.",
    props: StatProps,
    binds: { value: { kind: "any" }, series: { kind: "rows", of: { kind: "record", fields: { date: { kind: "date" }, value: { kind: "number" } } } } },
    events: {},
    size: { minSpan: 3, idealSpan: 4, minHeight: 2 },
    use: ["a total with how it moved over time"],
    avoid: ["fewer than two points of history: use stat"],
    examples: [{
      prompt: "What I spent this month and how it moved",
      node: { id: "n_spent", type: "stat.trend", props: { label: "Spent in December", format: "currency:EUR" }, bind: { value: "spend | sum:amount", series: "spend | bucket:day,date | sum:amount" } },
    }],
    empty: "No figure yet",
    a11y: { role: "group", label: "Figure with trend" },
    copy: ["label", "caption"],
  });

export const listManifest = blockManifest({
    type: "list",
    version: 1,
    category: "data",
    summary: "A list of rows with a main line, an optional second line and a detail on the right.",
    props: z.object({
      primary: FieldSchema.default("title"),
      secondary: FieldSchema.optional(),
      meta: FieldSchema.optional(),
      metaFormat: FormatSchema.optional(),
      max: z.int().min(1).max(MAX_ROWS).default(50),
      label: z.string().max(60).default(""),
    }),
    binds: { rows: ROWS },
    events: { rowSelect: RowSelect },
    size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
    use: ["tasks, chats, people or any short records", "a list the owner opens items from"],
    avoid: ["records with many columns to compare: use table"],
    examples: [{ prompt: "My open tasks", node: { id: "n_tasks", type: "list", props: { primary: "title", meta: "due", metaFormat: "date:MMM d" }, bind: { rows: "tasks" } } }],
    empty: "Nothing in this list yet",
    a11y: { role: "list", label: "List" },
    copy: ["label"],
  });

export const tableManifest = blockManifest({
    type: "table",
    version: 1,
    category: "data",
    summary: "Rows with aligned columns the owner can compare and open.",
    props: z.object({ columns: z.array(ColumnSchema).max(12).default([]), max: z.int().min(1).max(MAX_ROWS).default(100), label: z.string().max(60).default("") }),
    binds: { rows: ROWS },
    events: { rowSelect: RowSelect },
    size: { minSpan: 6, idealSpan: 12, minHeight: 4 },
    use: ["records with three or more fields to compare", "expenses, runs, files"],
    avoid: ["one or two fields per record: use list"],
    examples: [{
      prompt: "Every expense this month",
      node: { id: "n_rows", type: "table", props: { columns: [{ field: "date", format: "date:MMM d" }, { field: "merchant" }, { field: "amount", format: "currency:EUR", align: "end" }] }, bind: { rows: "spend" } },
    }],
    empty: "No rows yet",
    a11y: { role: "table", label: "Table" },
    copy: ["label"],
  });

export const feedManifest = blockManifest({
    type: "feed",
    version: 1,
    category: "data",
    summary: "A stream of recent events, newest first, each with when it happened.",
    props: z.object({ title: FieldSchema.default("title"), body: FieldSchema.optional(), time: FieldSchema.optional(), max: z.int().min(1).max(MAX_ROWS).default(30), label: z.string().max(60).default("") }),
    binds: { rows: ROWS },
    events: {},
    size: { minSpan: 3, idealSpan: 4, minHeight: 4 },
    use: ["notifications, agent activity, recent changes"],
    avoid: ["items the owner needs to compare: use table"],
    examples: [{ prompt: "What my agents did today", node: { id: "n_activity", type: "feed", props: { title: "summary", time: "at" }, bind: { rows: "events | sort:-at | limit:30" } } }],
    empty: "Nothing has happened yet",
    a11y: { role: "feed", label: "Activity" },
    copy: ["label"],
  });

export const keyvalueManifest = blockManifest({
    type: "keyvalue",
    version: 1,
    category: "data",
    summary: "Labelled facts about one record, such as a plan, an account or a run.",
    props: z.object({
      fields: z.array(z.object({ field: FieldSchema, label: z.string().max(40).optional(), format: FormatSchema.optional() })).max(16).default([]),
      label: z.string().max(60).default(""),
    }),
    binds: { record: { kind: "any" } },
    events: {},
    size: { minSpan: 3, idealSpan: 4, minHeight: 2 },
    use: ["details of one selected item", "a short summary of settings"],
    avoid: ["many records: use table"],
    examples: [{ prompt: "Details of the selected run", node: { id: "n_run", type: "keyvalue", props: { fields: [{ field: "status" }, { field: "started", format: "ago" }] }, bind: { record: "run" } } }],
    empty: "Nothing to show yet",
    a11y: { role: "group", label: "Details" },
    copy: ["label"],
  });

export const emptyManifest = blockManifest({
    type: "empty",
    version: 1,
    category: "data",
    summary: "A calm message for a part of a view that has nothing in it yet.",
    props: z.object({ title: z.string().max(60).default("Nothing here yet"), body: z.string().max(160).optional() }),
    binds: {},
    events: {},
    size: { minSpan: 2, idealSpan: 6, minHeight: 2 },
    use: ["a placeholder the owner will fill by talking"],
    avoid: ["data that is still loading: blocks draw their own loading state"],
    examples: [{ prompt: "Leave room for notes", node: { id: "n_notes_empty", type: "empty", props: { title: "No notes yet" } } }],
    empty: "Nothing here yet",
    a11y: { role: "status", label: "Empty" },
    copy: ["title"],
  });

export const skeletonManifest = blockManifest({
    type: "skeleton",
    version: 1,
    category: "data",
    summary: "Grey placeholder lines while something is being built.",
    props: z.object({ lines: z.int().min(1).max(8).default(3) }),
    binds: {},
    events: {},
    size: { minSpan: 2, idealSpan: 4, minHeight: 2 },
    use: ["a region Matrix is still composing"],
    avoid: ["a block waiting for data: it draws its own loading state"],
    examples: [{ prompt: "Hold a spot while it builds", node: { id: "n_wait", type: "skeleton", props: { lines: 3 } } }],
    empty: "Loading",
    a11y: { role: "status", label: "Loading" },
  });

export const textBlockManifest = blockManifest({
    type: "text",
    version: 1,
    category: "data",
    summary: "Plain words: a heading, a sentence or a caption.",
    props: z.object({ text: z.string().max(2000).default(""), variant: z.enum(["title", "body", "caption"]).default("body") }),
    binds: { text: { kind: "string" } },
    events: {},
    size: { minSpan: 1, idealSpan: 12, minHeight: 1 },
    use: ["a section heading", "a short note the owner wrote"],
    avoid: ["figures: bind them in stat"],
    examples: [{ prompt: "Call this section Today", node: { id: "n_heading", type: "text", props: { text: "Today", variant: "title" } } }],
    empty: "No text yet",
    a11y: { role: "paragraph", label: "Text" },
  });

export const badgeManifest = blockManifest({
    type: "badge",
    version: 1,
    category: "data",
    summary: "A short label, or one of the five status states with its colour.",
    props: z.object({ label: z.string().max(24).optional(), status: StatusSchema.optional() }),
    binds: { label: { kind: "string" }, status: { kind: "string" } },
    events: {},
    size: { minSpan: 1, idealSpan: 2, minHeight: 1 },
    use: ["an agent or task status", "a short tag"],
    avoid: ["a sentence: use text"],
    examples: [{ prompt: "Show whether the deploy needs me", node: { id: "n_deploy", type: "badge", bind: { status: "deploy.status" } } }],
    empty: "No status yet",
    a11y: { role: "group", label: "Badge" },
    copy: ["label"],
  });
