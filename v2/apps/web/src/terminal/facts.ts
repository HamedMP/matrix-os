import type { TerminalsPort } from "@mos/client";
import type { Session, SessionId, TerminalAgent, TerminalFacts } from "@mos/contracts";
import { harnessNames, isHarness, type Harness } from "@mos/ui/components/harness-icon";
import type { Status } from "@mos/ui/components/status";
import { useMemo, useSyncExternalStore } from "react";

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
  if (name === "claude") return "claude-code";
  return (Object.keys(harnessNames) as Harness[]).find((id) => harnessNames[id] === name);
};

/**
 * Terminals attached from another computer's Herdr report their agent through the live world, not through
 * terminal facts. Fill the agent in from the session so the icon and state show everywhere facts are read.
 */
export const withSessionAgents = (facts: readonly TerminalFacts[], sessions: readonly Session[]) => {
  const agents = new Map(
    sessions.flatMap((session) => {
      const harness = session.kind === "agent" ? harnessOf(session.harness) : undefined;
      return harness ? [[session.id, { session, harness }] as const] : [];
    }),
  );
  if (agents.size === 0) return facts;
  const known = new Set(facts.map((entry) => entry.sessionId));
  const filled = facts.map((entry) => {
    const live = entry.agent ? undefined : agents.get(entry.sessionId);
    return live ? { ...entry, agent: { harness: live.harness, state: live.session.status, detail: null } } : entry;
  });
  const missing = [...agents.values()]
    .filter(({ session }) => !known.has(session.id))
    .map(({ session, harness }): TerminalFacts => ({
      sessionId: session.id,
      title: session.title,
      name: null,
      process: null,
      cwd: null,
      agent: { harness, state: session.status, detail: null },
      turn: 0,
    }));
  return [...filled, ...missing];
};

export const useTerminalFacts = (port?: TerminalsPort) => {
  const local = useTerminals();
  const terminals = port ?? local;
  const sessions = useWorld().sessions;
  const facts = useSyncExternalStore(terminals.subscribe, () => terminals.facts());
  return useMemo(() => withSessionAgents(facts, sessions), [facts, sessions]);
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
  if (!agent || !isHarness(agent.harness)) return undefined;
  return { harness: agent.harness, status: statusOf[agent.state], detail: agent.detail };
};
