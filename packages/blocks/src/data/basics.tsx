/** Small blocks: keyvalue, empty, skeleton, text and badge. */
import { z } from "zod/v4";
import { BLACKBOARD_STATUS_STATES, type BlackboardStatusState } from "@matrix-os/brand/themes/blackboard/index";
import { defineBlock } from "../manifest.js";
import { FieldSchema, FormatSchema, formatValue } from "../format.js";
import { label, quiet, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";

export const keyvalue = defineBlock({
  manifest: {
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
  },
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const record = data.record && typeof data.record === "object" && !Array.isArray(data.record) ? (data.record as Record<string, unknown>) : {};
    const fields = props.fields.length > 0 ? props.fields : Object.keys(record).slice(0, 12).map((field) => ({ field, label: undefined, format: undefined }));
    return (
      <div role="group" aria-label={props.label || "Details"} style={surface}>
        <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: "var(--space) calc(var(--space) * 2)" }}>
          {fields.map((field) => (
            <div key={field.field} style={{ display: "contents" }}>
              <dt style={label}>{field.label ?? field.field}</dt>
              <dd style={{ margin: 0, textAlign: "end", fontVariantNumeric: "tabular-nums" }}>{formatValue(record[field.field], field.format, theme)}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  },
});

export const empty = defineBlock({
  manifest: {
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
  },
  Component: ({ props }) => (
    <div role="status" style={{ ...surface, display: "grid", gap: "calc(var(--space) * 0.5)", placeItems: "center", textAlign: "center", minHeight: 88 }}>
      <p style={{ margin: 0 }}>{props.title}</p>
      {props.body ? <p style={quiet}>{props.body}</p> : null}
    </div>
  ),
});

export const skeleton = defineBlock({
  manifest: {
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
  },
  Component: ({ props }) => (
    <div role="status" aria-busy aria-label="Loading" style={{ ...surface, display: "grid", gap: "var(--space)" }}>
      {Array.from({ length: props.lines }, (_, index) => (
        <span key={index} style={{ display: "block", height: 10, width: index === props.lines - 1 ? "60%" : "100%", borderRadius: "var(--r1)", background: "var(--s3)" }} />
      ))}
    </div>
  ),
});

const VARIANTS = {
  title: { fontSize: 22, fontWeight: 400, color: "var(--tx)" },
  body: { fontSize: 15, color: "var(--tx)" },
  caption: { fontSize: 13, color: "var(--mu)" },
} as const;

export const textBlock = defineBlock({
  manifest: {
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
  },
  Component: ({ props, data }) => {
    const words = typeof data.text === "string" ? data.text : props.text;
    if (props.variant === "title") return <h2 style={{ margin: 0, ...VARIANTS.title }}>{words}</h2>;
    return <p style={{ margin: 0, lineHeight: 1.5, ...VARIANTS[props.variant] }}>{words}</p>;
  },
});

const StatusSchema = z.enum(BLACKBOARD_STATUS_STATES);

export const badge = defineBlock({
  manifest: {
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
  },
  Component: ({ props, data }) => {
    const { statusWords } = useBlockTheme();
    const parsed = StatusSchema.safeParse(data.status ?? props.status);
    const status: BlackboardStatusState | undefined = parsed.success ? parsed.data : undefined;
    const words = typeof data.label === "string" ? data.label : props.label ?? (status ? statusWords[status] : "");
    return (
      <span
        role="group"
        aria-label={words || "Badge"}
        style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 24, padding: "0 10px", borderRadius: 12, background: "var(--s3)", color: "var(--mu)", fontSize: 12, whiteSpace: "nowrap" }}
      >
        {status ? <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: `var(--status-${status})` }} /> : null}
        {words}
      </span>
    );
  },
});
