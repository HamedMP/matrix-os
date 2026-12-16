/** Time blocks (stack F1): timeline, calendar.week and calendar.month. Server-safe (no React). */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { FieldSchema, FormatSchema } from "#blocks/format";
import { MAX_ROWS, ROWS, RowSelect } from "#blocks/manifests/data";

/** The day the calendar opens on and marks as today; bind it, never type it. */
const ANCHOR = { kind: "date" } as const;
const Label = z.string().max(60).default("");

export const timelineManifest = blockManifest({
  type: "timeline",
  version: 1,
  category: "data",
  summary: "Events of one day or project in time order, each with its time and a dot.",
  props: z.object({
    time: FieldSchema.default("at"),
    timeFormat: FormatSchema.default("date:HH:mm"),
    title: FieldSchema.default("title"),
    detail: FieldSchema.optional(),
    status: FieldSchema.optional(),
    max: z.int().min(1).max(MAX_ROWS).default(30),
    label: Label,
  }),
  binds: { rows: ROWS },
  events: {},
  size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
  use: ["today's plan, the steps of a run, a project's milestones"],
  avoid: ["events across many days: use calendar.week or calendar.month"],
  examples: [{ prompt: "What is on today", node: { id: "n_today", type: "timeline", props: { time: "start", title: "title" }, bind: { rows: "events | sort:start" } } }],
  empty: "Nothing scheduled",
  a11y: { role: "list", label: "Timeline" },
  copy: ["label"],
});

export const calendarWeekManifest = blockManifest({
  type: "calendar.week",
  version: 1,
  category: "data",
  summary: "One week of events placed by day and hour, moving a week at a time.",
  props: z.object({
    start: FieldSchema.default("start"),
    end: FieldSchema.default("end"),
    title: FieldSchema.default("title"),
    group: FieldSchema.optional(),
    days: z.union([z.literal(5), z.literal(7)]).default(7),
    label: Label,
  }),
  binds: { events: ROWS, anchor: ANCHOR },
  events: { eventSelect: RowSelect },
  size: { minSpan: 6, idealSpan: 8, minHeight: 5 },
  use: ["meetings and blocks of time this week"],
  avoid: ["a whole month at a glance: use calendar.month", "one day: use timeline"],
  examples: [{ prompt: "My week", node: { id: "n_week", type: "calendar.week", props: { days: 5 }, bind: { events: "events", anchor: "today" } } }],
  empty: "Nothing this week",
  a11y: { role: "region", label: "Week" },
  copy: ["label"],
});

export const calendarMonthManifest = blockManifest({
  type: "calendar.month",
  version: 1,
  category: "data",
  summary: "A month grid with a dot on each day that has events, moving a month at a time.",
  props: z.object({ date: FieldSchema.default("date"), label: Label }),
  binds: { events: ROWS, anchor: ANCHOR },
  events: { daySelect: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }) },
  size: { minSpan: 4, idealSpan: 4, minHeight: 4 },
  use: ["which days of the month are busy", "picking a day to look at"],
  avoid: ["times within a day: use calendar.week"],
  examples: [{ prompt: "This month at a glance", node: { id: "n_month", type: "calendar.month", bind: { events: "events", anchor: "today" } } }],
  empty: "No dates yet",
  a11y: { role: "grid", label: "Month" },
  copy: ["label"],
});
