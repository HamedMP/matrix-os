import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { TerminalRef, TerminalTab } from "@matrix-os/contracts";
import { TerminalRuntimeError } from "@matrix-os/terminal-runtime";
import type { Context } from "hono";
import { boundedOperation } from "../bounded-operation.js";

export const TERMINAL_TAB_TOKEN_PREFIX = "mtt_";
const TOKEN_PATTERN = /^mtt_[a-f0-9]{64}$/;
const MAX_CREDENTIALS = 1_024;
const LIVE_CHECK_TIMEOUT_MS = 1_500;
const VERIFIED_TERMINAL = Symbol("verifiedAgentTerminal");

export type VerifiedAgentTerminalBinding = TerminalRef & { incarnation?: string };

export type TerminalCredentialEnvironment = Readonly<{ MATRIX_TERMINAL_TOKEN: string }>;
export interface TerminalCredentialLifetime {
  /** Abort on exit, termination or loss of lifecycle observation for this launch. */
  signal: AbortSignal;
  /** Check this exact live process and incarnation, even if an exit event is still in flight. */
  isCurrent(signal: AbortSignal): Promise<boolean>;
}

export interface TerminalCredentialLaunchResult {
  tab: TerminalTab;
  /** Present only after private delivery into a new tab. An idempotent response carries no lifetime. */
  lifetime?: TerminalCredentialLifetime;
}

interface Entry {
  ref: TerminalRef;
  incarnation?: string;
  lifetime: TerminalCredentialLifetime;
  revoke(): void;
}

function digest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export function createTerminalTabCredentials({ capacity = MAX_CREDENTIALS } = {}) {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_CREDENTIALS) {
    throw new RangeError("Invalid terminal credential capacity");
  }
  // Oldest credentials are evicted first. The registry and its listeners share the same cap.
  const entries = new Map<Buffer, Entry>();
  let closed = false;

  function revokeTab(ref: TerminalRef, incarnation?: string): void {
    for (const entry of entries.values()) {
      if (entry.ref.workspaceId === ref.workspaceId && entry.ref.tabId === ref.tabId
        && (incarnation === undefined || entry.incarnation === incarnation)) entry.revoke();
    }
  }

  async function verifyBinding(token: string): Promise<VerifiedAgentTerminalBinding | undefined> {
    if (token.length !== TERMINAL_TAB_TOKEN_PREFIX.length + 64 || !TOKEN_PATTERN.test(token)) return undefined;
    const hash = digest(token);
    let key: Buffer | undefined;
    // Buffer keys use identity. Compare digest bytes in constant time without an early match exit.
    for (const candidate of entries.keys()) {
      if (timingSafeEqual(hash, candidate)) key = candidate;
    }
    if (!key) return undefined;
    const entry = entries.get(key)!;
    const { lifetime } = entry;
    try {
      if (await boundedOperation((signal) => lifetime.isCurrent(signal), LIVE_CHECK_TIMEOUT_MS, lifetime.signal)
        && !lifetime.signal.aborted && entries.has(key)) return { ...entry.ref, ...(entry.incarnation ? { incarnation: entry.incarnation } : {}) };
    } catch (error) {
      if (!lifetime.signal.aborted && entries.has(key)) {
        console.warn("[terminal-agent] Credential liveness check failed", error instanceof Error ? "Error" : "unknown_error");
      }
    }
    entry.revoke();
    return undefined;
  }

  return {
    async verify(token: string): Promise<TerminalRef | undefined> {
      const binding = await verifyBinding(token);
      return binding ? { workspaceId: binding.workspaceId, tabId: binding.tabId } : undefined;
    },
    verifyBinding,

    async launch(start: (options: { env: TerminalCredentialEnvironment }) => Promise<TerminalCredentialLaunchResult>): Promise<TerminalTab> {
      if (closed) throw new TerminalRuntimeError("unavailable");
      const token = TERMINAL_TAB_TOKEN_PREFIX + randomBytes(32).toString("hex");
      const hash = digest(token);
      const { tab, lifetime } = await start({ env: { MATRIX_TERMINAL_TOKEN: token } });
      if (closed || !lifetime || lifetime.signal.aborted || tab.accessScope !== "owner"
        || (tab.status !== "running" && tab.status !== "idle")) return tab;

      const ref = { workspaceId: tab.workspaceId, tabId: tab.id };
      revokeTab(ref);
      if (entries.size >= capacity) entries.values().next().value?.revoke();
      const revoke = () => {
        lifetime.signal.removeEventListener("abort", revoke);
        entries.delete(hash);
      };
      entries.set(hash, { ref, incarnation: tab.incarnation, lifetime, revoke });
      lifetime.signal.addEventListener("abort", revoke, { once: true });
      return tab;
    },

    revokeTab,

    revokeWorkspace(workspaceId: string): void {
      for (const entry of entries.values()) {
        if (entry.ref.workspaceId === workspaceId) entry.revoke();
      }
    },

    close(): void {
      closed = true;
      for (const entry of entries.values()) entry.revoke();
    },
  };
}

export type TerminalTabCredentials = ReturnType<typeof createTerminalTabCredentials>;

/** Called by authMiddleware only, after validating the credential and its route. */
export function markVerifiedAgentTerminal(c: Context, binding: VerifiedAgentTerminalBinding): void {
  c.set(VERIFIED_TERMINAL as never, Object.freeze({ ...binding }));
}

/** Private admission can keep the physical incarnation captured by credential verification. */
export function getVerifiedAgentTerminalBinding(c: Context): VerifiedAgentTerminalBinding | undefined {
  return c.get(VERIFIED_TERMINAL as never) as VerifiedAgentTerminalBinding | undefined;
}

export function getVerifiedAgentTerminal(c: Context): TerminalRef | undefined {
  const binding = getVerifiedAgentTerminalBinding(c);
  return binding ? { workspaceId: binding.workspaceId, tabId: binding.tabId } : undefined;
}
