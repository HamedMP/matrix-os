/** Small blocks: keyvalue, empty, skeleton, text and badge. */
import type { BlackboardStatusState } from "@matrix-os/brand/themes/blackboard/index";
import { keyvalueManifest, emptyManifest, skeletonManifest, textBlockManifest, badgeManifest, StatusSchema } from "../manifests/data.js";
import { defineBlock } from "../manifest.js";
import { formatValue } from "../format.js";
import { label, quiet, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";

export const keyvalue = defineBlock({
  manifest: keyvalueManifest,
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
  manifest: emptyManifest,
  Component: ({ props }) => (
    <div role="status" style={{ ...surface, display: "grid", gap: "calc(var(--space) * 0.5)", placeItems: "center", textAlign: "center", minHeight: 88 }}>
      <p style={{ margin: 0 }}>{props.title}</p>
      {props.body ? <p style={quiet}>{props.body}</p> : null}
    </div>
  ),
});

export const skeleton = defineBlock({
  manifest: skeletonManifest,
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
  manifest: textBlockManifest,
  Component: ({ props, data }) => {
    const words = typeof data.text === "string" ? data.text : props.text;
    if (props.variant === "title") return <h2 style={{ margin: 0, ...VARIANTS.title }}>{words}</h2>;
    return <p style={{ margin: 0, lineHeight: 1.5, ...VARIANTS[props.variant] }}>{words}</p>;
  },
});

export const badge = defineBlock({
  manifest: badgeManifest,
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
