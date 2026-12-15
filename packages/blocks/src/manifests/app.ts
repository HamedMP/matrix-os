/** Agent and app blocks: manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { STATUS_STATES } from "@matrix-os/contracts/blackboard";
import { blockManifest } from "#blocks/manifest";

export const StatusSchema = z.enum(STATUS_STATES);

export const SLUG = /^[a-z0-9][a-z0-9_-]{0,79}$/;

export const agentCardManifest = blockManifest({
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
  });

export const appTileManifest = blockManifest({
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
  });
