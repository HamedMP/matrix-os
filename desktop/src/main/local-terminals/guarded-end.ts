import { z } from "zod/v4";
import { agentWireFactsFromHc } from "@matrix-os/contracts/terminal-agent-status";
import { LOCAL_TERMINAL_LIST_MAX, LocalTerminalIdSchema, type LocalTerminalEndProof } from "../../shared/local-terminals";
import type { HcConnection } from "./hc-client";

// Herdr 0.1.23 allocates canonical terminal ids monotonically within a running core.
// A direct socket dies when that registry is replaced. An SSH relay has neither guarantee.
const DIRECT_END_VERSION = "0.1.23";
const CoreList = z.object({
  terminals: z.array(z.object({
    address: z.string(),
    created_ms: z.unknown(),
    state: z.string(),
    foreground: z.unknown(),
  })).max(LOCAL_TERMINAL_LIST_MAX),
});

export function createLocalGuardedEnd(currentConnection: () => HcConnection | null) {
  // A repeated shortcut must not start a second kill while the first is pending.
  const pending = new Set<string>();
  const MAX_PENDING = 32;
  return async (id: string, expected: LocalTerminalEndProof, canDispatch: () => boolean = () => true): Promise<boolean> => {
    const core = currentConnection();
    if (core?.version !== DIRECT_END_VERSION || !LocalTerminalIdSchema.safeParse(id).success ||
      pending.size >= MAX_PENDING || pending.has(id) || !canDispatch()) return false;
    pending.add(id);
    try {
      const inventory = CoreList.parse(await core.call("terminal.list", {}));
      const matches = inventory.terminals.filter(({ address }) => address === id);
      const live = matches.length === 1 ? matches[0] : undefined;
      if (live?.state !== "live" || live.created_ms !== expected.createdAtMs) return false;
      const { foreground } = agentWireFactsFromHc(live, { observedAtMs: null });
      if (!foreground || foreground.name !== expected.foreground.name ||
        (foreground.agent ?? undefined) !== expected.foreground.agent ||
        currentConnection() !== core || !canDispatch()) return false;
      await core.call("terminal.kill", { terminal: id });
      return currentConnection() === core;
    } finally { pending.delete(id); }
  };
}
