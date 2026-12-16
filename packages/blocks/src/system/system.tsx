/** integration.card and usage.meter. */
import { integrationCardManifest, usageMeterManifest } from "../manifests/code.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { figure, label, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorAt, initial, num, record, text } from "../values.js";

/** Read by assistive tech; the segmented bar beside it is what the eye reads. */
const VISUALLY_HIDDEN = { position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap" } as const;

export const INTEGRATION_ID = /^[a-z0-9][a-z0-9_.-]{0,79}$/;

export const integrationCard = defineBlock({
  manifest: integrationCardManifest,
  Component: ({ data, emit }) => {
    const integration = record(data.integration);
    const id = text(integration.id, 80);
    const name = text(integration.name, 60) || id;
    const summary = text(integration.summary, 120);
    const connected = integration.connected === true;
    return (
      <article aria-label={name || "Integration"} style={{ ...surface, display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)" }}>
        <span aria-hidden style={{ width: 40, height: 40, flex: "none", borderRadius: "var(--r2)", background: "var(--s3)", display: "grid", placeItems: "center" }}>{initial(name)}</span>
        <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
          <span>{name}</span>
          {summary ? <span style={{ ...label, fontSize: 12 }}>{summary}</span> : null}
        </span>
        {connected ? (
          <span style={{ ...label, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 10px", borderRadius: 12, background: "var(--s3)" }}>
            <span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: "var(--ok)" }} />
            connected
          </span>
        ) : INTEGRATION_ID.test(id) ? (
          <button type="button" aria-label={`Connect ${name}`} onClick={() => emit("connect", { id })} style={{ minHeight: 44, padding: "0 calc(var(--space) * 2)", borderRadius: "var(--r2)", border: 0, background: "var(--tx)", color: "var(--bg)", font: "inherit", fontSize: 14, cursor: "pointer" }}>
            Connect
          </button>
        ) : null}
      </article>
    );
  },
});

export const usageMeter = defineBlock({
  manifest: usageMeterManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const used = num(data.used) ?? 0;
    const limit = num(data.limit);
    const scale = limit !== null && limit > 0 ? Math.max(limit, used) : Math.max(used, 1);
    const parts = rowsOf(data.parts, 6)
      .map((row) => ({ row, value: num(row.value) }))
      .filter((part): part is { row: Record<string, unknown>; value: number } => part.value !== null && part.value > 0);
    const segments = parts.length > 0 ? parts : [{ row: { label: "" }, value: used }];
    return (
      <div role="group" aria-label={props.label || "Usage"} style={{ ...surface, position: "relative", display: "grid", gap: "var(--space)" }}>
        {props.label ? <p style={label}>{props.label}</p> : null}
        <p style={{ margin: 0, display: "flex", alignItems: "baseline", gap: "var(--space)" }}>
          <span style={figure}>{formatValue(used, props.format, theme)}</span>
          {limit !== null ? <span style={{ ...label, fontSize: 13 }}>{`of ${formatValue(limit, props.format, theme)}`}</span> : null}
        </p>
        <meter aria-label={props.label || "Usage"} min={0} max={scale} value={used} style={VISUALLY_HIDDEN} />
        <span aria-hidden style={{ display: "flex", gap: 2, height: 6, borderRadius: 3, overflow: "hidden", background: "var(--s3)" }}>
          {segments.map((part, index) => (
            <span key={rowKey(part.row, index)} style={{ width: `${(part.value / scale) * 100}%`, background: colorAt(index) }} />
          ))}
        </span>
        {parts.length > 0 ? (
          <ul aria-label="Parts" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: "calc(var(--space) * 1.5)" }}>
            {parts.map((part, index) => (
              <li key={rowKey(part.row, index)} style={{ ...label, fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
                <span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: colorAt(index) }} />
                {text(part.row.label, 24)}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  },
});
