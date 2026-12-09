import { NodeIdSchema } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError } from "./errors.js";
import type { AgentOrchestrationServices } from "./services.js";
import type { AccountResumeRequest } from "@matrix-os/contracts/ai-accounts";

export type ContinueReason = "account_reset" | "handoff" | "credit";

/** D20 port 'agents.sessionControl' (WS-15 5.6b Wait, LC-19): resume a paused agent session. */
export interface AgentSessionControl {
  /** Available only with a trusted pause reader and an account-bound fresh-run launcher. */
  resumeOnAccount?: ((offer: AccountResumeRequest) => Promise<boolean>) | undefined;
  /**
   * `sessionRef` is an agent node id, or `terminal:<workspaceId>:<tabId>`. True when the
   * continue note reached a live agent (or already did for this reason recently); false
   * when the session cannot continue. Never throws.
   */
  continueSession(sessionRef: string, reason: ContinueReason): Promise<boolean>;
}

const NOTES: Record<ContinueReason, string> = {
  account_reset: "Your account limit has reset. Continue where you left off.",
  handoff: "You are taking over this session. Read the context above and continue.",
  credit: "Matrix AI credit is available now. Continue where you left off.",
};
/** One continue per session and reason in this window, so a repeated Wait never types twice. */
const DEDUPE_MS = 10 * 60_000;
const DEDUPE_MAX = 256;
const TERMINAL_REF = /^terminal:([A-Za-z0-9_.-]{1,128}):([A-Za-z0-9_.-]{1,128})$/;

export function createSessionControl(options: {
  services: () => Promise<AgentOrchestrationServices | null>;
  accountResume?: () => AgentSessionControl["resumeOnAccount"];
  now?: () => number;
}): AgentSessionControl {
  const now = options.now ?? Date.now;
  const recent = new Map<string, number>();

  function remember(key: string): void {
    recent.delete(key);
    recent.set(key, now());
    for (const [entry, at] of recent) {
      if (recent.size <= DEDUPE_MAX && now() - at < DEDUPE_MS) break;
      recent.delete(entry);
    }
  }

  return {
    get resumeOnAccount() { return options.accountResume?.(); },
    async continueSession(sessionRef, reason) {
      if (typeof sessionRef !== "string" || !Object.hasOwn(NOTES, reason)) return false;
      try {
        const services = await options.services();
        if (!services) return false;
        const terminal = TERMINAL_REF.exec(sessionRef);
        const node = terminal
          ? await services.spawn.forTab(services.ownerId, { workspaceId: terminal[1]!, tabId: terminal[2]! })
          : NodeIdSchema.safeParse(sessionRef).success ? await services.spawn.get(services.ownerId, sessionRef) : null;
        if (!node || (node.state !== "live" && node.state !== "starting")) return false;
        const key = `${node.id}|${reason}`;
        const last = recent.get(key);
        if (last !== undefined && now() - last < DEDUPE_MS) return true;
        await services.nodes.send(services.ownerId, node.id, NOTES[reason], { name: "Matrix", tabId: "matrix" });
        remember(key);
        return true;
      } catch (error: unknown) {
        if (!(error instanceof AgentsError)) console.warn("[agents] continue session failed:", error instanceof Error ? error.name : "unknown_error");
        return false;
      }
    },
  };
}
