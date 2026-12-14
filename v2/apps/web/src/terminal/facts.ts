import type { ComputersState, TerminalsPort } from "@mos/client";
import type { Session, SessionId, TerminalAgent, TerminalFacts } from "@mos/contracts";
import { harnessNames, isHarness, type Harness } from "@mos/ui/components/harness-icon";
import type { Status } from "@mos/ui/components/status";
import { useMemo, useSyncExternalStore } from "react";

import { liveFacts } from "../computers/live-model";
import { useComputers } from "../computers/use-computers";
import { useTerminals, useWorld } from "../world";
import type { Pane } from "./store";

const shells = new Set(["bash", "zsh", "fish", "sh", "dash", "ksh", "tcsh", "csh", "nu", "login", "xonsh", "elvish"]);
const shellPrompt = /^[^@\s]+@[^:\s]+:\s*(.+)$/;

export const home = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+/, "~");

const basename = (path: string) => (path === "~" ? "~" : (path.split("/").findLast(Boolean) ?? path));

/** Sessions name their harness by id or by display name ("Claude Code"); icons need the id. */
export const harnessOf = (name: string | null): Harness | undefined => {
  if (!name) return undefined;
  if (isHarness(name)) return name;
  const value = name.trim().toLowerCase();
  if (value === "claude") return "claude-code";
  return Object.keys(harnessNames)
    .filter(isHarness)
    .find((id) => id === value || harnessNames[id].toLowerCase() === value);
};

export const withSessionAgents = (
  facts: readonly TerminalFacts[],
  sessions: readonly Session[],
  state?: ComputersState,
  computerId?: string,
) => {
  const result = new Map(facts.map((fact) => [fact.sessionId, fact]));
  for (const session of sessions) {
    if (computerId && session.computerId !== computerId) continue;
    const existing = result.get(session.id);
    const harness = session.kind === "agent" ? harnessOf(session.harness) : undefined;
    if (!harness || existing?.agent) continue;
    result.set(session.id, {
      sessionId: session.id,
      title: session.title,
      name: null,
      cwd: null,
      process: null,
      turn: 0,
      ...existing,
      agent: { harness, state: session.status, detail: null },
    });
  }
  if (state) for (const [id, fact] of liveFacts(state, computerId)) result.set(id, fact);
  return [...result.values()];
};

export const useTerminalFacts = (port?: TerminalsPort) => {
  const local = useTerminals();
  const terminals = port ?? local;
  const sessions = useWorld().sessions;
  const state = useComputers();
  const facts = useSyncExternalStore(terminals.subscribe, () => terminals.facts());
  return useMemo(() => withSessionAgents(facts, sessions, state), [facts, sessions, state]);
};

export const factsFor = (all: readonly TerminalFacts[], sessionId: SessionId | null) =>
  sessionId ? all.find((entry) => entry.sessionId === sessionId) : undefined;

const isShell = (name: string) => shells.has(name.replace(/^-/, ""));

const processLabel = (facts: TerminalFacts | undefined) => {
  const process = facts?.process;
  if (!process || isShell(process.name)) return undefined;
  const words = process.argv.length > 0 ? process.argv : [process.name];
  const [first, ...rest] = words;
  const program = first ? basename(first) : process.name;
  return [program, ...rest].join(" ").slice(0, 60);
};

const promptPath = (title: string) => shellPrompt.exec(title.trim())?.[1];

export const busyProgram = (facts: TerminalFacts | undefined) => {
  const agent = paneAgent(facts);
  if (agent && (agent.status === "working" || agent.status === "needs-you")) return harnessNames[agent.harness];
  return processLabel(facts);
};

export const paneCwd = (pane: Pane | undefined, facts: TerminalFacts | undefined) => {
  const raw = facts?.cwd ?? pane?.cwd ?? (pane ? promptPath(pane.title) : undefined);
  return raw ? home(raw) : undefined;
};

export const paneName = (pane: Pane | undefined, facts?: TerminalFacts) => {
  if (!pane) return "Terminal";
  if (facts?.sessionId.startsWith("ses_live-")) return facts.name || facts.title || pane.title;
  const named = pane.name?.trim() || facts?.name?.trim();
  if (named) return named;
  const title = (facts?.title ?? pane.title).trim();
  if (title && promptPath(title) === undefined) return title;
  const program = processLabel(facts);
  if (program) return program;
  const cwd = paneCwd(pane, facts);
  return cwd ? basename(cwd) : "Terminal";
};

export const paneDetail = (pane: Pane, facts: TerminalFacts | undefined) => {
  const cwd = paneCwd(pane, facts);
  if (!cwd) return undefined;
  return cwd === paneName(pane, facts) ? undefined : cwd;
};

export type PaneAgent = { readonly harness: Harness; readonly status: Status; readonly detail: string | null };

const statusOf: Readonly<Record<TerminalAgent["state"], Status>> = {
  working: "working",
  "needs-you": "needs-you",
  done: "done",
  idle: "idle",
  failed: "failed",
};

export const paneAgent = (facts: TerminalFacts | undefined): PaneAgent | undefined => {
  const agent = facts?.agent;
  const harness = harnessOf(agent?.harness ?? null);
  if (!agent || !harness) return undefined;
  return { harness, status: statusOf[agent.state], detail: agent.detail };
};
