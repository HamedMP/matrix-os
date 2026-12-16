/** agent.card and app.tile. */
import { agentCardManifest, appTileManifest, StatusSchema, SLUG } from "../manifests/app.js";
import { defineBlock } from "../manifest.js";
import { label, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { AppIcon } from "./AppIcon.js";

/** App slugs as the gateway accepts them; anything else gets no icon request. */
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function str(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export const agentCard = defineBlock({
  manifest: agentCardManifest,
  Component: ({ data }) => {
    const { statusWords } = useBlockTheme();
    const agent = record(data.agent);
    const parsed = StatusSchema.safeParse(agent.status);
    const status = parsed.success ? parsed.data : "idle";
    const where = [str(agent.provider, 40), str(agent.computer, 40)].filter(Boolean).join(" · ");
    return (
      <article style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space)" }}>
          <strong style={{ fontWeight: 500 }}>{str(agent.name, 60)}</strong>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--mu)" }}>
            <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: `var(--status-${status})` }} />
            {statusWords[status]}
          </span>
        </div>
        {where ? <p style={label}>{where}</p> : null}
        {agent.task ? <p style={{ margin: 0, fontSize: 14 }}>{str(agent.task, 200)}</p> : null}
      </article>
    );
  },
});

export const appTile = defineBlock({
  manifest: appTileManifest,
  Component: ({ props, data, emit }) => {
    const app = record(data.app);
    const slug = str(app.slug, 80);
    const safe = SLUG.test(slug);
    const name = str(app.name, 40) || slug;
    const icon = props.size === "sm" ? 40 : 56;
    return (
      <button
        type="button"
        aria-label={`Open ${name}`}
        disabled={!safe}
        onClick={() => emit("open", { slug })}
        style={{ display: "grid", justifyItems: "center", gap: 6, minHeight: 44, minWidth: 44, padding: "var(--space)", background: "transparent", border: 0, borderRadius: "var(--r2)", color: "var(--tx)", font: "inherit", fontSize: 13, cursor: safe ? "pointer" : "default" }}
      >
        <AppIcon slug={slug} name={name} size={icon} />
        <span>{name}</span>
      </button>
    );
  },
});
