import { createHash } from "node:crypto";
import { MAYBE_INPUT_KIND, type InboxSourceUpsert } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError } from "./errors.js";

export const MAYBE_INPUT_SUPPRESSION_MS = 30 * 60_000;

/** One inbox row per owner and physical node, independent of the sampled prompt or poll. */
export function maybeInputSourceRef(nodeId: string): string {
  return `maybe:${createHash("sha256").update(nodeId).digest("hex")}`;
}

export function validateMaybeInput(input: InboxSourceUpsert): void {
  if (input.kind !== MAYBE_INPUT_KIND) {
    if (input.source === "watchdog" && input.sourceRef.startsWith("maybe:")) throw new AgentsError("invalid_request");
    return;
  }
  if (input.source !== "watchdog" || input.target.kind !== "node" || input.sourceRef !== maybeInputSourceRef(input.target.nodeId)
    || input.suggestedReplies?.length || input.actions?.some(action => action.type !== "open" && action.type !== "not_blocked")) {
    throw new AgentsError("invalid_request");
  }
}
