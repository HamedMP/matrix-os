/** agent.card and app.tile. */
import { useEffect, useRef, useState } from "react";
import { z } from "zod/v4";
import { BLACKBOARD_STATUS_STATES } from "@matrix-os/brand/themes/blackboard/index";
import { defineBlock } from "../manifest.js";
import { label, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";

const StatusSchema = z.enum(BLACKBOARD_STATUS_STATES);
/** App slugs as the gateway accepts them; anything else gets no icon request. */
const SLUG = /^[a-z0-9][a-z0-9_-]{0,79}$/;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function str(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export const agentCard = defineBlock({
  manifest: {
    type: "agent.card",
    version: 1,
    category: "agent",
    summary: "One agent: its name, status, provider, computer and current task.",
    props: z.object({}),
    binds: { agent: { kind: "any" } },
    events: {},
    size: { minSpan: 3, idealSpan: 4, minHeight: 2 },
    use: ["one running or pinned agent"],
    avoid: ["many agents: use agent.board"],
    examples: [{ prompt: "Show my reviewer agent", node: { id: "n_reviewer", type: "agent.card", bind: { agent: "agents | filter:name=Reviewer | first" } } }],
    empty: "No agent yet",
    a11y: { role: "article", label: "Agent" },
  },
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
  manifest: {
    type: "app.tile",
    version: 1,
    category: "app",
    summary: "An app's icon and name; pressing it opens the app.",
    props: z.object({ size: z.enum(["sm", "md"]).default("md") }),
    binds: { app: { kind: "any" } },
    events: { open: z.object({ slug: z.string().regex(SLUG) }) },
    size: { minSpan: 1, idealSpan: 2, minHeight: 2 },
    use: ["one app on a home view"],
    avoid: ["many apps: use app.grid"],
    examples: [{ prompt: "A shortcut to Notes", node: { id: "n_notes", type: "app.tile", bind: { app: "apps | filter:slug=notes | first" }, actions: { open: { op: "apps.open", input: { slug: "{{ item.slug }}" } } } } }],
    empty: "No app",
    a11y: { role: "button", label: "App" },
  },
  Component: ({ props, data, emit }) => {
    const app = record(data.app);
    const slug = str(app.slug, 80);
    const safe = SLUG.test(slug);
    const name = str(app.name, 40) || slug;
    const icon = props.size === "sm" ? 40 : 56;
    // Remember which slug failed, so a new app gets a fresh try (AGENTS.md: reset imgFailed when the icon URL changes).
    const [failedSlug, setFailedSlug] = useState<string | null>(null);
    const showIcon = safe && failedSlug !== slug;
    const image = useRef<HTMLImageElement>(null);
    // A server-rendered image can fail before React attaches onError; check once mounted.
    useEffect(() => {
      const element = image.current;
      if (element && element.complete && element.naturalWidth === 0 && element.currentSrc) setFailedSlug(slug);
    }, [slug]);
    return (
      <button
        type="button"
        aria-label={`Open ${name}`}
        disabled={!safe}
        onClick={() => emit("open", { slug })}
        style={{ display: "grid", justifyItems: "center", gap: 6, minHeight: 44, minWidth: 44, padding: "var(--space)", background: "transparent", border: 0, borderRadius: "var(--r2)", color: "var(--tx)", font: "inherit", fontSize: 13, cursor: safe ? "pointer" : "default" }}
      >
        {showIcon ? (
          <img ref={image} src={`/icons/${slug}.png`} alt="" width={icon} height={icon} onError={() => setFailedSlug(slug)} style={{ borderRadius: "var(--r2)" }} />
        ) : (
          <span aria-hidden style={{ width: icon, height: icon, borderRadius: "var(--r2)", background: "var(--s3)", display: "grid", placeItems: "center", color: "var(--mu)", fontSize: icon / 2.5 }}>
            {name.slice(0, 1).toUpperCase()}
          </span>
        )}
        <span>{name}</span>
      </button>
    );
  },
});
