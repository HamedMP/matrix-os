import { useEffect, useMemo } from "react";
import type { StudioComputer } from "@/platform/computers";
import type { HarnessState } from "./agents";
import { HARNESSES } from "./agents";
import { factsKey, type TerminalFacts } from "./model";
import { useTerminals, type ComputerLink } from "./store";

/**
 * This Mac's terminals: the app's private herdr-core, reached through Electron main
 * (`window.studioHost.localTerminals`, contract in studio-next-gaps.md "electron-main contract").
 * They join the same facts, rows and panes as computer terminals, under the This Mac computer,
 * with `workspaceId: "local"` and the herdr-core address (`t7`, `vps/t7`) as the tab id.
 * The bridge is feature-detected: in the web page there is no This Mac.
 */

export const THIS_MAC = "this-mac";
export const LOCAL_WORKSPACE = "local";

type LocalStatus = "idle" | "working" | "done" | "blocked" | "error";
export interface LocalFact {
  id: string;
  title: string;
  status: LocalStatus | null;
  statusAt: number | null;
  turn: number;
  seenTurn: number | null;
  finished: boolean;
  finishedSeen?: boolean;
  agent?: "claude" | "codex" | "opencode" | "pi";
  folder?: string;
}
export interface LocalStreamHandle {
  input(data: string, binary: boolean): void;
  ack(count: number): void;
  focus(focused: boolean): void;
  close(): void;
}
type Ok = { ok: boolean };
/** The slice of the preload bridge Studio's terminals use (structural, so this folder needs no main types). */
export interface LocalBridge {
  invoke(channel: "local-terminal:watch", request: Record<string, never>): Promise<{ status: string; terminals?: LocalFact[] }>;
  invoke(channel: "local-terminal:create", request: { cols: number; rows: number; agent?: string; folder?: string }): Promise<{ status: string; id?: string }>;
  invoke(channel: "local-terminal:attach", request: { id: string; cols: number; rows: number }): Promise<{ ok: boolean; attachId?: number }>;
  invoke(channel: "local-terminal:resize", request: { attachId: number; cols: number; rows: number }): Promise<Ok>;
  invoke(channel: "local-terminal:detach", request: { attachId: number }): Promise<Ok>;
  invoke(channel: "local-terminal:kill" | "local-terminal:seen" | "local-terminal:remove", request: { id: string }): Promise<Ok>;
  invoke(channel: "local-terminal:rename", request: { id: string; name: string }): Promise<Ok>;
  invoke(channel: "local-terminal:agents", request: Record<string, never>): Promise<{ status: string; agents?: Record<string, boolean> }>;
  onFacts(listener: (terminals: LocalFact[]) => void): () => void;
  stream(attachId: number, handlers?: { output(data: Uint8Array): void; closed(): void }): LocalStreamHandle | null;
}

export function localBridge(): LocalBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window.studioHost as unknown as { localTerminals?: LocalBridge } | undefined)?.localTerminals;
  return bridge && typeof bridge.invoke === "function" ? bridge : null;
}

/** In the desktop app This Mac is always a computer (its own herdr-core), even before the inventory lists it. */
export const LOCAL_THIS_MAC: StudioComputer = { slot: THIS_MAC, label: "This Mac", kind: "this-mac", health: "online", meta: "", identity: { emoji: "🦊", color: "yellow" } };

/**
 * The desktop app's This Mac, offline (no green dot) when Electron main reports its terminal runtime
 * missing or unreachable (`local-terminal:watch` → not-installed / unavailable).
 */
export function thisMacFor(link: ComputerLink | undefined): StudioComputer {
  // meta stays empty: for an offline computer it reads as "last seen …", which This Mac has none of.
  return link === "error" || link === "offline" ? { ...LOCAL_THIS_MAC, health: "offline" } : LOCAL_THIS_MAC;
}

export function withThisMac(computers: readonly StudioComputer[], desktop: boolean = localBridge() !== null, link?: ComputerLink): readonly StudioComputer[] {
  if (!desktop || computers.some((computer) => computer.kind === "this-mac")) return computers;
  return [...computers, thisMacFor(link)];
}

/** `withThisMac` that follows This Mac's runtime link, for the sidebar, status bar and pickers. */
export function useWithThisMac(computers: readonly StudioComputer[], desktop: boolean = localBridge() !== null): readonly StudioComputer[] {
  const link = useTerminals((state) => state.links[THIS_MAC]);
  return useMemo(() => withThisMac(computers, desktop, link), [computers, desktop, link]);
}

export const isLocal = (target: { workspaceId: string }): boolean => target.workspaceId === LOCAL_WORKSPACE;

/** herdr-core facts as Studio terminal facts. Done-and-unseen follows turns, as Herdr marks it. */
export function factsFromLocal(computer: string, terminals: readonly LocalFact[], previous: Record<string, TerminalFacts> = {}): Record<string, TerminalFacts> {
  const next: Record<string, TerminalFacts> = {};
  terminals.forEach((terminal, index) => {
    const key = factsKey(computer, LOCAL_WORKSPACE, terminal.id);
    const unseenDone = terminal.finished ? terminal.finishedSeen === false : terminal.status === "done" && terminal.seenTurn !== terminal.turn;
    next[key] = {
      ...previous[key],
      key,
      computer,
      workspaceId: LOCAL_WORKSPACE,
      tabId: terminal.id,
      name: terminal.title || terminal.id,
      cwd: terminal.folder ?? "",
      state: terminal.finished ? "finished" : "live",
      ...(terminal.status ? { agentStatus: terminal.status } : {}),
      ...(terminal.statusAt ? { changedAt: new Date(terminal.statusAt).toISOString() } : {}),
      unseenDone,
      ...(terminal.agent ? { agent: terminal.agent } : {}),
      order: index,
    };
  });
  return next;
}

/** Replaces This Mac's facts, leaving every other computer's alone. */
export function applyLocal(all: Record<string, TerminalFacts>, computer: string, terminals: readonly LocalFact[]): Record<string, TerminalFacts> {
  const prefix = `${computer}|${LOCAL_WORKSPACE}:`;
  const kept: Record<string, TerminalFacts> = {};
  const previous: Record<string, TerminalFacts> = {};
  for (const [key, value] of Object.entries(all)) (key.startsWith(prefix) ? previous : kept)[key] = value;
  return { ...kept, ...factsFromLocal(computer, terminals, previous) };
}

let following: { refs: number; stop: () => void } | null = null;

/** Follows This Mac's terminal facts while something shows terminals (one watch per window). */
export function useFollowLocal(computer: string | null): void {
  useEffect(() => {
    const bridge = localBridge();
    if (!bridge || !computer) return;
    if (!following) {
      const apply = (terminals: readonly LocalFact[]) => useTerminals.getState().setFacts((all) => applyLocal(all, computer, terminals));
      const off = bridge.onFacts(apply);
      bridge.invoke("local-terminal:watch", {}).then((reply) => {
        if (reply.status === "ready" && reply.terminals) apply(reply.terminals);
        useTerminals.getState().setLink(computer, reply.status === "ready" ? "live" : "error");
      }).catch((error: unknown) => {
        console.warn("[studio] this mac terminals unavailable", error instanceof Error ? error.name : "unknown");
        useTerminals.getState().setLink(computer, "error");
      });
      following = { refs: 0, stop: off };
    }
    following.refs += 1;
    return () => {
      if (!following) return;
      following.refs -= 1;
      if (following.refs > 0) return;
      following.stop();
      following = null;
    };
  }, [computer]);
}

/** Starts a terminal on This Mac (a shell, or a harness by id), sized like a pane. */
export async function createLocal(options: { agent?: string; folder?: string } = {}): Promise<string> {
  const bridge = localBridge();
  if (!bridge) throw new Error("this mac terminals need the desktop app");
  const reply = await bridge.invoke("local-terminal:create", { cols: 120, rows: 36, ...options });
  if (reply.status !== "ready" || !reply.id) throw new Error(`this mac terminal ${reply.status}`);
  return reply.id;
}

export async function localCall(channel: "local-terminal:kill" | "local-terminal:seen" | "local-terminal:remove", id: string): Promise<void> {
  const bridge = localBridge();
  if (!bridge) return;
  const reply = await bridge.invoke(channel, { id });
  if (!reply.ok) throw new Error(`${channel} refused`);
}

export async function renameLocal(id: string, name: string): Promise<void> {
  const bridge = localBridge();
  if (!bridge) return;
  const reply = await bridge.invoke("local-terminal:rename", { id, name: name.slice(0, 64) });
  if (!reply.ok) throw new Error("rename refused");
}

/** Harnesses This Mac's login shell can start, as the 25.1 menu lists them (no npm installs here). */
export async function localHarnesses(): Promise<HarnessState[]> {
  const bridge = localBridge();
  if (!bridge) throw new Error("no desktop bridge");
  const reply = await bridge.invoke("local-terminal:agents", {});
  if (reply.status !== "ready" || !reply.agents) throw new Error(`agents ${reply.status}`);
  const agents = reply.agents;
  return HARNESSES.filter((harness) => harness.id in agents).map((harness) => ({ ...harness, installPackage: null, state: agents[harness.id] ? "installed" : "missing" }));
}
