import { lstat, open, mkdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { AgentSessionStateStore, AgentKind } from "./agent-session-state.js";
import { codexTerminalHookAction, isOrderedCodexHookEvent } from "./codex-terminal-hook-action.js";
import { withAgentBridgeTty } from "./agent-bridge-tty.js";
import { encodeProgramStatus } from "@matrix-os/contracts/terminal-program-status";

const MAX_BRIDGE_STDIN_BYTES = 65_536;
const BRIDGE_LOCK_RETRIES = 50;
const BRIDGE_LOCK_RETRY_MS = 10;
const BRIDGE_LOCK_STALE_MS = 30_000;

export interface IngestAgentBridgePayloadOptions {
  agent: AgentKind;
  eventName: string;
  sessionName: string;
  occurredAt: string;
  payload: Record<string, unknown>;
  store: AgentSessionStateStore;
  /** Zellij pane number of the hooked agent (`ZELLIJ_PANE_ID`), for per-tab status. */
  paneId?: string;
  homePath?: string;
}

export async function ingestAgentBridgePayload(options: IngestAgentBridgePayloadOptions): Promise<void> {
  const { store, paneId, homePath, ...bridgeInput } = options;
  const { normalizeAgentBridgeEvents } = await import("./agent-session-bridges.js");
  const events = normalizeAgentBridgeEvents(bridgeInput);
  for (const event of events) {
    await store.apply(event);
  }
  // Canonical workspaces hold many tabs in one zellij session, so the
  // session-keyed store above cannot say which tab is working; the pane can.
  if (events.length && paneId && homePath && /^[0-9]{1,9}$/.test(paneId) && /^matrix-(?:w-|rt_)[0-9a-f]{32}$/.test(options.sessionName)) {
    const { agentStatusForHookEvent, writeTerminalPaneStatus } = await import("@matrix-os/terminal-runtime");
    const status = events.map((event) => agentStatusForHookEvent(event.type)).filter((word) => word !== undefined).at(-1);
    if (status) await writeTerminalPaneStatus({ homePath, sessionName: options.sessionName, paneId, status, source: "hook" });
  }
}

export async function withBridgeFileLock<T>(homePath: string, fn: () => Promise<T>): Promise<T> {
  const directory = join(homePath, "system", "agent-sessions");
  const lockPath = join(directory, ".bridge.lock");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let attempt = 0;
  while (true) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try {
        return await fn();
      } finally {
        await handle.close();
        await unlink(lockPath).catch((err: unknown) => {
          if (!isMissingFileError(err)) console.warn("[matrix-agent-bridge] lock cleanup failed");
        });
      }
    } catch (err: unknown) {
      if (!isAlreadyExistsError(err)) throw err;
      if (attempt === BRIDGE_LOCK_RETRIES - 1) {
        throw new Error("Agent bridge lock unavailable", { cause: err });
      }
      if (await removeStaleBridgeLock(lockPath)) continue;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, BRIDGE_LOCK_RETRY_MS));
      attempt += 1;
    }
  }
}

async function removeStaleBridgeLock(lockPath: string): Promise<boolean> {
  try {
    const metadata = await lstat(lockPath);
    if (!metadata.isFile() || Date.now() - metadata.mtimeMs <= BRIDGE_LOCK_STALE_MS) return false;
    await unlink(lockPath);
    return true;
  } catch (err: unknown) {
    if (isMissingFileError(err)) return true;
    throw err;
  }
}

async function readBoundedStdin(): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const rawChunk of process.stdin) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    total += chunk.byteLength;
    if (total > MAX_BRIDGE_STDIN_BYTES) throw new Error("Agent bridge payload too large");
    chunks.push(chunk);
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Invalid agent bridge payload");
  }
  return parsed as Record<string, unknown>;
}

/**
 * The OSC 7501 report a hook means for an agent in a herdr-core terminal
 * (`HC_TERMINAL_ID`), so herdr-core records it as the program's own status
 * (spec 2772 agent-status S5). Claude Code speaks 7501 itself; null for it,
 * outside hc, and for hooks that change no state.
 */
export async function programStatusForHook(agent: AgentKind, eventName: string, payload: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<string | null> {
  if (agent === "claude" || !env.HC_TERMINAL_ID) return null;
  if (eventName === "Interrupt") {
    return agent === "codex" && payload.hook_event_name === eventName ? encodeProgramStatus({ state: "idle", app: agent }) : null;
  }
  const msg = agent === "codex" ? codexTerminalHookAction(eventName, payload) : undefined;
  if (eventName === "PreToolUse") return msg ? encodeProgramStatus({ state: "working", app: agent, msg }) : null;
  const { normalizeAgentBridgeEvents } = await import("./agent-session-bridges.js");
  const events = normalizeAgentBridgeEvents({ agent, eventName, sessionName: "herdr", occurredAt: new Date().toISOString(), payload });
  if (!events.length) return null;
  const { agentStatusForHookEvent } = await import("@matrix-os/terminal-runtime");
  const state = events.map((event) => agentStatusForHookEvent(event.type)).filter((word) => word !== undefined).at(-1);
  if (!state) return null;
  const kind = state === "blocked" ? (/permission/i.test(eventName) ? "permission" : eventName === "Elicitation" ? "question" : undefined) : undefined;
  return encodeProgramStatus({ state, ...(kind ? { kind } : {}), app: agent, ...(msg ? { msg } : {}) });
}

/** Hooks that mean the pane moved past any prompt it was showing (APR-5). */
const PANE_MOVED_ON = new Set(["PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "Stop"]);

/**
 * Blocking `PermissionRequest` (spec 2782 APR-1): prints the decision for the
 * harness on stdout, or nothing so the pane shows its own prompt.
 */
async function approvalMain(agent: AgentKind, payload: Record<string, unknown>, sessionName: string, paneId: string, homePath: string): Promise<void> {
  if (agent !== "claude") return;
  const { claudePermissionOutput, localBridgeConnection, requestApproval } = await import("../agents/approval-bridge.js");
  // No token at all means no gateway for this home: the pane prompts as before.
  if (!await localBridgeConnection(process.env)) return;
  // Read again before every call: a gateway restart during the hold writes a new token.
  const decision = await requestApproval({ connection: () => localBridgeConnection(process.env), caller: { sessionName, paneId }, harness: agent, payload, homePath });
  if (decision) process.stdout.write(claudePermissionOutput(decision, payload));
}

async function notePaneMovedOn(sessionName: string, paneId: string, payload: Record<string, unknown>, homePath: string): Promise<void> {
  const { localBridgeConnection, notifyPaneResolved } = await import("../agents/approval-bridge.js");
  const connection = await localBridgeConnection(process.env);
  if (!connection) return;
  await notifyPaneResolved({ connection, caller: { sessionName, paneId }, payload, homePath });
}

async function main(): Promise<void> {
  try {
    const eventName = process.argv[3];
    const sessionName = process.env.ZELLIJ_SESSION_NAME;
    const agent = process.argv[2] === "codex" ? "codex" : (await import("./agent-session-state.js")).AgentKindSchema.parse(process.argv[2]);
    if (agent === "codex" && (eventName === "PreToolUse" || eventName === "Interrupt") && (sessionName || !process.env.HC_TERMINAL_ID)) return;
    if (eventName && !sessionName && process.argv[4] !== "approval") {
      const payload = await readBoundedStdin();
      const sequence = await programStatusForHook(agent, eventName, payload, process.env);
      if (sequence) await withAgentBridgeTty(agent === "codex", async tty => {
        if (agent === "codex" && isOrderedCodexHookEvent(eventName)) {
          const { writeOrderedCodexAction } = await import("./codex-terminal-action-order.js");
          await writeOrderedCodexAction(eventName, payload, tty, sequence);
        } else {
          await tty.write(sequence);
        }
      });
      return;
    }
    if (!eventName || !sessionName) return;
    const homePath = resolve(process.env.MATRIX_HOME ?? process.env.HOME ?? "");
    if (!homePath) return;
    const payload = await readBoundedStdin();
    const paneId = process.env.ZELLIJ_PANE_ID;
    if (process.argv[4] === "approval") {
      if (eventName === "PermissionRequest" && paneId && /^[0-9]{1,9}$/.test(paneId)) await approvalMain(agent, payload, sessionName, paneId, homePath);
      return;
    }
    if (PANE_MOVED_ON.has(eventName) && paneId && /^[0-9]{1,9}$/.test(paneId)) {
      await notePaneMovedOn(sessionName, paneId, payload, homePath).catch((error: unknown) => {
        console.warn("[matrix-agent-bridge] pane note skipped:", error instanceof Error ? error.name : "unknown_error");
      });
    }
    const { AgentSessionStateStore } = await import("./agent-session-state.js");
    const store = new AgentSessionStateStore({ homePath });
    await withBridgeFileLock(homePath, () => ingestAgentBridgePayload({
      agent,
      eventName,
      sessionName,
      occurredAt: new Date().toISOString(),
      payload,
      store,
      ...(process.env.ZELLIJ_PANE_ID ? { paneId: process.env.ZELLIJ_PANE_ID, homePath } : {}),
    }));
  } catch (err: unknown) {
    void err;
    console.warn("[matrix-agent-bridge] event ignored");
  }
}

function isAlreadyExistsError(err: unknown): boolean {
  return err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "EEXIST";
}

function isMissingFileError(err: unknown): boolean {
  return err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT";
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main();
}
