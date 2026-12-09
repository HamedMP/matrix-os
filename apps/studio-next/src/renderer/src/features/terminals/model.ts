import { z } from "zod/v4";
import type { AgentKind, AgentStatus } from "@matrix-os/studio-ui";

/**
 * Terminal facts as the sidebar, tabs and pane headers need them, built from the
 * computer's `/ws/terminal/events` stream (snapshot, events, attention) plus the
 * workspace list (revision, agent). Pure: parsing and reducing only.
 */

const Ref = z.object({ workspaceId: z.string().regex(/^tws_[0-9a-f]{32}$/), tabId: z.string().regex(/^tt_[0-9a-f]{32}$/) });
const AgentStatusSchema = z.enum(["idle", "working", "done", "blocked", "error"]);
const Name = z.string().max(512);
const FactsSchema = z.object({
  ref: Ref,
  name: Name,
  cwd: z.string().max(4096).optional(),
  projectId: z.string().max(200).optional(),
  state: z.enum(["live", "finished"]),
  exitCode: z.number().int().nullable().optional(),
  agentStatus: AgentStatusSchema.optional(),
  statusAt: z.string().max(64).optional(),
});
const EventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("created"), ref: Ref, tab: FactsSchema }),
  z.object({ kind: z.literal("removed"), ref: Ref }),
  z.object({ kind: z.literal("finished"), ref: Ref, exitCode: z.number().int().nullable() }),
  z.object({ kind: z.literal("status"), ref: Ref, status: AgentStatusSchema.nullable() }),
  z.object({ kind: z.literal("title"), ref: Ref, name: Name }),
]);
export const EventsFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), seq: z.number(), tabs: z.array(FactsSchema).max(10_240) }),
  z.object({ type: z.literal("attention"), seq: z.number(), tabs: z.record(z.string().max(80), z.object({ doneAt: z.string().max(64), seen: z.boolean() })) }),
  z.object({ type: z.literal("event"), seq: z.number(), event: EventSchema }),
  z.object({ type: z.literal("heartbeat"), seq: z.number() }),
  z.object({ type: z.literal("missed"), seq: z.number() }),
  z.object({ type: z.literal("shutdown"), seq: z.number() }),
  z.object({ type: z.literal("error"), code: z.string().max(40) }),
]);
export type EventsFrame = z.infer<typeof EventsFrameSchema>;

export interface TerminalFacts {
  /** `${computer}|${workspaceId}:${tabId}` */
  key: string;
  computer: string;
  workspaceId: string;
  tabId: string;
  name: string;
  cwd: string;
  projectId?: string;
  state: "live" | "finished";
  exitCode?: number | null;
  agentStatus?: z.infer<typeof AgentStatusSchema>;
  /** When status last changed (ISO), for "2m" metas. */
  changedAt?: string;
  /** Done and not opened since. */
  unseenDone?: boolean;
  /** From the workspace list: needed to rename. */
  revision?: number;
  agent?: string;
  order?: number;
}

export const refKey = (workspaceId: string, tabId: string): string => `${workspaceId}:${tabId}`;
export const factsKey = (computer: string, workspaceId: string, tabId: string): string => `${computer}|${refKey(workspaceId, tabId)}`;

type FactsMap = Record<string, TerminalFacts>;

function fromWire(computer: string, tab: z.infer<typeof FactsSchema>, previous?: TerminalFacts): TerminalFacts {
  return {
    ...previous,
    key: factsKey(computer, tab.ref.workspaceId, tab.ref.tabId),
    computer,
    workspaceId: tab.ref.workspaceId,
    tabId: tab.ref.tabId,
    name: tab.name,
    cwd: tab.cwd ?? previous?.cwd ?? "",
    ...(tab.projectId ? { projectId: tab.projectId } : {}),
    state: tab.state,
    ...(tab.exitCode !== undefined ? { exitCode: tab.exitCode } : {}),
    ...(tab.agentStatus ? { agentStatus: tab.agentStatus } : {}),
    ...(tab.statusAt ? { changedAt: tab.statusAt } : {}),
  };
}

/** Applies one events frame to one computer's facts. Returns the same map when nothing changed. */
export function applyFrame(all: FactsMap, computer: string, frame: EventsFrame, now: () => string = () => new Date().toISOString()): FactsMap {
  const prefix = `${computer}|`;
  if (frame.type === "snapshot") {
    const next: FactsMap = {};
    for (const [key, value] of Object.entries(all)) if (!key.startsWith(prefix)) next[key] = value;
    for (const tab of frame.tabs) {
      const key = factsKey(computer, tab.ref.workspaceId, tab.ref.tabId);
      next[key] = fromWire(computer, tab, all[key]);
    }
    return next;
  }
  if (frame.type === "attention") {
    let next = all;
    for (const [key, value] of Object.entries(all)) {
      if (!key.startsWith(prefix)) continue;
      const entry = frame.tabs[refKey(value.workspaceId, value.tabId)];
      const unseenDone = entry ? !entry.seen : false;
      const changedAt = entry?.doneAt ?? value.changedAt;
      if (value.unseenDone !== unseenDone || value.changedAt !== changedAt) {
        if (next === all) next = { ...all };
        next[key] = { ...value, unseenDone, ...(changedAt ? { changedAt } : {}) };
      }
    }
    return next;
  }
  if (frame.type !== "event") return all;
  const event = frame.event;
  const key = factsKey(computer, event.ref.workspaceId, event.ref.tabId);
  const current = all[key];
  switch (event.kind) {
    case "created":
      return { ...all, [key]: { ...fromWire(computer, event.tab, current), changedAt: event.tab.statusAt ?? now() } };
    case "removed": {
      if (!current) return all;
      const next = { ...all };
      delete next[key];
      return next;
    }
    case "finished":
      return current ? { ...all, [key]: { ...current, state: "finished", exitCode: event.exitCode, changedAt: now() } } : all;
    case "status": {
      if (!current) return all;
      const { agentStatus: _old, ...rest } = current;
      return { ...all, [key]: { ...rest, ...(event.status ? { agentStatus: event.status } : {}), changedAt: now() } };
    }
    case "title":
      return current && current.name !== event.name ? { ...all, [key]: { ...current, name: event.name } } : all;
  }
}

/** The Studio status of a terminal (Figma 3030:31): needs you, working, done, failed, idle. */
export function statusOf(facts: TerminalFacts | undefined): AgentStatus {
  if (!facts) return "offline";
  if (facts.agentStatus === "blocked") return "needs-you";
  if (facts.agentStatus === "error") return "failed";
  if (facts.agentStatus === "working") return "working";
  if (facts.state === "finished") return facts.exitCode && facts.exitCode !== 0 ? "failed" : facts.unseenDone ? "done" : "idle";
  if (facts.agentStatus === "done") return facts.unseenDone === false ? "idle" : "done";
  return "idle";
}

/** True while a program is busy in the terminal, so ending it asks first. */
export function isBusy(facts: TerminalFacts | undefined): boolean {
  if (!facts || facts.state === "finished") return false;
  return facts.agentStatus === "working" || facts.agentStatus === "blocked";
}

const AGENTS: readonly AgentKind[] = ["claude", "codex", "opencode", "pi", "hermes", "antigravity"];
/** The harness running in a terminal: its launch record first, then its name ("fix-ci · claude"). */
export function agentOf(facts: Pick<TerminalFacts, "agent" | "name"> | undefined): AgentKind {
  const provider = facts?.agent?.toLowerCase();
  const fromProvider = AGENTS.find((agent) => provider?.includes(agent));
  if (fromProvider) return fromProvider;
  const words = facts?.name.toLowerCase().split(/[^a-z]+/) ?? [];
  return AGENTS.find((agent) => words.includes(agent)) ?? "shell";
}

/** "fix-ci · claude" for an agent terminal, the plain name otherwise. */
export function titleOf(facts: TerminalFacts): string {
  const agent = agentOf(facts);
  return agent === "shell" || facts.name.toLowerCase().includes(agent) ? facts.name : `${facts.name} · ${agent}`;
}

/** Short relative age: "now", "2m", "1h", "3d". */
export function ago(iso: string | undefined, now: number = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "";
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** Right-hand meta of a sidebar row (Figma 3b.1): "Needs you", "exit 1", "Done", or the age. */
export function metaOf(facts: TerminalFacts, now?: number): { text: string; tone?: "needs-you" | "failed" } {
  const status = statusOf(facts);
  if (status === "needs-you") return { text: "Needs you", tone: "needs-you" };
  if (status === "failed") return { text: facts.exitCode != null && facts.exitCode !== 0 ? `exit ${facts.exitCode}` : "Failed", tone: "failed" };
  if (status === "done") return { text: "Done" };
  return { text: ago(facts.changedAt, now) };
}

/** "~/projects" for a home-relative cwd, as Herdr shows it. */
export function displayPath(cwd: string): string {
  if (!cwd) return "~";
  if (cwd.startsWith("/") || cwd.startsWith("~")) return cwd.replace(/^\/home\/[^/]+/, "~");
  return `~/${cwd}`;
}
