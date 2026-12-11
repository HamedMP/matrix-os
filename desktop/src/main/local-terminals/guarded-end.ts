import { z } from "zod/v4";
import { LocalTerminalAddressSchema, type LocalTerminalEndProof } from "../../shared/local-terminals";
import type { HcConnection } from "./hc-client";

const TerminalObservation = z.object({
  address: LocalTerminalAddressSchema,
  created_ms: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullish(),
  state: z.enum(["live", "finished"]),
});

/** End the exact selected address through the existing version-checked Herdr connection. */
export function createFocusedNativeEnd(currentConnection: () => HcConnection | null) {
  const pending = new Set<string>();
  const MAX_PENDING = 32;
  return async (id: string, expected: LocalTerminalEndProof, canDispatch: () => boolean = () => true): Promise<boolean> => {
    const core = currentConnection();
    if (!core || !LocalTerminalAddressSchema.safeParse(id).success || pending.size >= MAX_PENDING || pending.has(id) || !canDispatch()) return false;
    pending.add(id);
    try {
      const target = { terminal: id };
      const live = TerminalObservation.safeParse(await core.call("terminal.get", target));
      if (!live.success || live.data.address !== id || currentConnection() !== core || !canDispatch()) return false;
      if (expected.createdAtMs != null && live.data.created_ms != null && expected.createdAtMs !== live.data.created_ms) return false;
      if (live.data.state === "finished") return true;

      // A live acknowledgement means Herdr could not observe termination. Keep the pane available for retry.
      const ended = TerminalObservation.safeParse(await core.call("terminal.kill", target, 15_000));
      const birth = expected.createdAtMs ?? live.data.created_ms;
      return currentConnection() === core && canDispatch() && ended.success && ended.data.address === id && ended.data.state === "finished"
        && (birth == null || ended.data.created_ms == null || birth === ended.data.created_ms);
    } finally { pending.delete(id); }
  };
}
