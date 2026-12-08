import type { BotToolRequest } from "@matrix-os/contracts";
import { BotBrokerActionError } from "../bots/broker-actions.js";
import { effectOf } from "../bots/integration-tools.js";
import { isManagedPiBinding, type PiRuntimeBinding } from "../bots/runtime-registry.js";
import type { RabbitActionPolicy } from "./action-policy.js";

/**
 * FR-16 rabbit action classes a bot tool call touches. Empty for reads and for
 * local workspace steps that no rabbit rule names (clone, branch, commit).
 */
export function rabbitActionsFor(request: BotToolRequest): string[] {
  switch (request.capability) {
    case "github.developer":
      return request.args.action === "push" || request.args.action === "pull_request" ? ["push_code"] : [];
    case "integration.call": {
      if (effectOf(request.args.service, request.args.action) !== "send") return [];
      return request.args.service === "github" && /comment/.test(request.args.action) ? ["post_github_comment"] : ["message_external"];
    }
    case "artifact.write":
      return [`edit_path:${request.args.relPath}`];
    default:
      return [];
  }
}

function isUndefinedTable(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "42P01";
}

/**
 * The broker-side rabbit gate: refuses a tool call before any effect when the
 * rabbit's effective rule for one of its action classes is `deny` (org deny,
 * owner rule or override). `ask` and `allow` leave the capability's own
 * approval flow in charge, so the gate only ever adds refusals.
 */
export function createRabbitActionGate(policy: RabbitActionPolicy, options: { enabled(): Promise<boolean> }) {
  return {
    async assert(binding: PiRuntimeBinding, request: BotToolRequest): Promise<void> {
      if (isManagedPiBinding(binding)) return;
      const actions = rabbitActionsFor(request);
      if (actions.length === 0 || !(await options.enabled())) return;
      for (const action of actions) {
        let rule: string;
        try {
          rule = await policy.check({ ownerId: binding.ownerId, botId: binding.botId, action });
        } catch (error: unknown) {
          // No rabbit ledger yet means no rabbit rows, so nothing can be denied (the fallback is ask_all).
          if (isUndefinedTable(error)) continue;
          // Any other read failure refuses: a deny we cannot read must not become an allow.
          console.warn("[rabbits] action policy unavailable", error instanceof Error ? error.name : "UnknownError");
          throw new BotBrokerActionError("unavailable");
        }
        if (rule === "deny") throw new BotBrokerActionError("denied");
      }
    },
  };
}
