import { terminalAgentReplyAt, type TerminalAgentStatus } from "@matrix-os/contracts/terminal-agent-status";
import type { TerminalTabFacts } from "../../terminal-agents/attention.js";
import { tabAgentStatus } from "../../terminal-agents/agent-status.js";
import type { StudioStatusKind } from "../icon-map.js";

/** What a terminal shows on its tab and pane header, Herdr-style (both hosts). */
export interface StudioTerminalPresence {
  agent: string | null;
  status: StudioStatusKind;
  activity: string | null;
  children?: Array<{ id: string; title: string; status: StudioStatusKind; agent?: string | null }>;
  program?: { name: string; pid?: number | null } | null;
  cwd?: string | null;
  kind?: "permission" | "question" | "auth" | "limit" | null;
  /** Set with kind `limit`: when the agent says its account limit resets. */
  limit?: { window: "5h" | "week" | "unknown"; resetsAt: string | null } | null;
  observedAt?: number | null;
  /** When the agent last replied (ISO), for attention's until-reply snooze; see `terminalAgentReplyAt`. */
  lastReplyAt?: string | null;
  stale?: boolean;
  explain?: readonly string[];
}

/** herdr-parity's resolved status → the presence the header and tab render. */
export function presenceFromAgentStatus(resolved: TerminalAgentStatus): StudioTerminalPresence {
  return {
    agent: resolved.agent, status: resolved.status, activity: resolved.activity, program: resolved.program, cwd: resolved.cwd,
    kind: resolved.kind ?? null, observedAt: resolved.observedAt, stale: resolved.stale, explain: resolved.explain,
    ...(resolved.limit ? { limit: resolved.limit } : {}),
    lastReplyAt: replyIso(terminalAgentReplyAt(resolved)),
  };
}

function replyIso(ms: number | null): string | null {
  return ms !== null && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** The account pool's harnesses, by the agent ids the status model reports. */
const POOL_HARNESS: Readonly<Record<string, "claude" | "codex" | "opencode" | "pi" | "antigravity" | "hermes">> = {
  claude: "claude", codex: "codex", opencode: "opencode", pi: "pi", antigravity: "antigravity", hermes: "hermes",
};

/**
 * Launch action for a terminal agent at a usage limit (both hosts, header and row menu):
 * open Settings › Account pool for its harness, with
 * `openSettings("agents-providers", { pool: harness })`. Never relaunches on its own.
 */
export function presenceLimitAction(
  presence: Pick<StudioTerminalPresence, "agent" | "status" | "kind"> | null | undefined,
): { label: "Choose another account"; harness: (typeof POOL_HARNESS)[string] } | null {
  if (!presence || presence.status !== "needs-you" || presence.kind !== "limit" || !presence.agent) return null;
  const harness = Object.hasOwn(POOL_HARNESS, presence.agent) ? POOL_HARNESS[presence.agent] : undefined;
  return harness ? { label: "Choose another account", harness } : null;
}

/**
 * A computer terminal's presence from `/ws/terminal/events` (keyed `workspaceId:tabId`), with the terminals its
 * agents started (`agentFacts.parentKey`). Null until the events stream knows the tab.
 */
export function gatewayTerminalPresence(sessionName: string, tabs: Readonly<Record<string, TerminalTabFacts>>, nowMs: number): StudioTerminalPresence | null {
  const tab = tabs[sessionName];
  if (!tab) return null;
  const presence = presenceFromAgentStatus(tabAgentStatus(tab, { nowMs }));
  const children = Object.entries(tabs)
    .filter(([, candidate]) => candidate.agentFacts?.parentKey === sessionName)
    .slice(0, 64)
    .map(([key, child]) => {
      const status = tabAgentStatus(child, { nowMs });
      // The child's own tab name (as its sidebar row), then what runs in it.
      return { id: key, title: child.name || status.program?.name || status.agent || "Terminal", status: status.status, agent: status.agent };
    });
  return children.length > 0 ? { ...presence, children } : presence;
}

const NEEDS_LABEL = { permission: "Needs approval", question: "Asked a question", auth: "Needs sign-in", limit: "Usage limit" } as const;

/** The header's activity line on both hosts: why it needs you first ("Needs approval"), then what it is doing. */
export function presenceActivity(
  presence: Pick<StudioTerminalPresence, "status" | "kind" | "activity" | "limit"> | null | undefined,
  options: { nowMs?: number; timeZone?: string; locale?: string } = {},
): string | null {
  if (!presence) return null;
  const needs = presence.status === "needs-you" && presence.kind ? NEEDS_LABEL[presence.kind] : null;
  // At a usage limit the agent's own line is long (Codex puts the time past 100 characters):
  // say when it resets instead, in the viewer's time.
  const resets = needs && presence.kind === "limit" ? resetPhrase(presence.limit?.resetsAt ?? null, options) : null;
  return [needs, resets ?? presence.activity].filter(Boolean).join(" · ") || null;
}

function resetPhrase(resetsAt: string | null, options: { nowMs?: number; timeZone?: string; locale?: string }): string | null {
  const at = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  if (!Number.isFinite(at)) return null;
  const zone = options.timeZone ? { timeZone: options.timeZone } : {};
  const day = new Intl.DateTimeFormat(options.locale, { ...zone, year: "numeric", month: "numeric", day: "numeric" });
  const sameDay = day.format(at) === day.format(options.nowMs ?? Date.now());
  const time = new Intl.DateTimeFormat(options.locale, {
    ...zone, hour: "numeric", minute: "2-digit", ...(sameDay ? {} : { month: "short", day: "numeric" }),
  }).format(at);
  return `resets ${time}`;
}
