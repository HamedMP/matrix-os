/** Agents and bots (stack F3): manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { ROWS, RowSelect } from "#blocks/manifests/data";

export const agentBoardManifest = blockManifest({
  type: "agent.board",
  version: 1,
  category: "agent",
  summary: "Agents in columns by their status, such as working, needs you and resting.",
  props: z.object({ label: z.string().max(60).default("") }),
  binds: { agents: ROWS },
  events: { agentSelect: RowSelect },
  size: { minSpan: 6, idealSpan: 8, minHeight: 3 },
  use: ["every agent at a glance, grouped by what they need"],
  avoid: ["one agent: use agent.card"],
  examples: [{ prompt: "All my agents by status", node: { id: "n_agents", type: "agent.board", bind: { agents: "agents" }, actions: { agentSelect: { op: "view.open", input: { agent: "{{ row.id }}" } } } } }],
  empty: "No agents yet",
  a11y: { role: "region", label: "Agents" },
  copy: ["label"],
});

export const agentStatusManifest = blockManifest({
  type: "agent.status",
  version: 1,
  category: "agent",
  summary: "One agent's live status in the owner's words, with what it is doing now.",
  props: z.object({}),
  binds: { status: { kind: "string" }, activity: { kind: "string" } },
  events: {},
  size: { minSpan: 2, idealSpan: 3, minHeight: 1 },
  use: ["an agent's state beside its name or in a header"],
  avoid: ["a whole agent with its task: use agent.card", "a status that is not an agent's: use badge"],
  examples: [{ prompt: "Is the builder working", node: { id: "n_builder", type: "agent.status", bind: { status: "agents | filter:name=Builder | first | pick:status", activity: "agents | filter:name=Builder | first | pick:task" } } }],
  empty: "No status yet",
  a11y: { role: "status", label: "Agent status" },
  isEmpty: (data) => typeof data.status !== "string" || data.status === "",
});

export const botCardManifest = blockManifest({
  type: "bot.card",
  version: 1,
  category: "agent",
  summary: "A bot with its schedule, where it reports, its tools, its last result and an on/off switch.",
  props: z.object({}),
  binds: { bot: { kind: "any" } },
  events: { toggle: z.object({ id: z.string().max(80), enabled: z.boolean() }) },
  size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
  use: ["a bot such as a morning brief"],
  avoid: ["a schedule with no bot behind it: use routine.card"],
  examples: [{ prompt: "My morning brief bot", node: { id: "n_brief", type: "bot.card", bind: { bot: "bots | filter:id=brief | first" }, actions: { toggle: { op: "bots.update", input: { id: "{{ id }}", enabled: "{{ enabled }}" } } } } }],
  empty: "No bot yet",
  a11y: { role: "article", label: "Bot" },
});

export const routineCardManifest = blockManifest({
  type: "routine.card",
  version: 1,
  category: "agent",
  summary: "A routine with the days it runs, its next run and how often it has run.",
  props: z.object({}),
  binds: { routine: { kind: "any" } },
  events: {},
  size: { minSpan: 3, idealSpan: 4, minHeight: 2 },
  use: ["a recurring job such as a weekly review"],
  avoid: ["a bot with tools and output: use bot.card"],
  examples: [{ prompt: "When my weekly review runs", node: { id: "n_review", type: "routine.card", bind: { routine: "routines | filter:name=Weekly review | first" } } }],
  empty: "No routine yet",
  a11y: { role: "article", label: "Routine" },
});
