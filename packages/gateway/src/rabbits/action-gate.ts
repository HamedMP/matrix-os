import type { BotToolRequest } from "@matrix-os/contracts";
import { BotBrokerActionError } from "../bots/broker-actions.js";
import { effectOf } from "../bots/integration-tools.js";
import { isManagedPiBinding, type PiRuntimeBinding } from "../bots/runtime-registry.js";
import type { RabbitActionPolicy } from "./action-policy.js";

/** Reads whether a rabbit is paused now (`paused_until` in the future). */
export type RabbitPauseReader = (ownerId: string, botId: string) => Promise<boolean>;

/**
 * FR-16 rabbit action classes a bot tool call touches. Empty for reads and for
 * local workspace steps that no rabbit rule names (clone, branch, commit).
 */
export function rabbitActionsFor(request: BotToolRequest): string[] {
  switch (request.capability) {
    case "github.developer":
      return request.args.action === "push" || request.args.action === "pull_request" ? ["push_code"] : [];
    case "integration.call": {
      const effect = effectOf(request.args.service, request.args.action);
      // Anything that reaches other people counts as a message, whatever the provider calls it (Linear comment_issue too).
      const messages = effect === "send" || (effect === "write" && /(^|_)(comment|reply|post|publish|message|invite|email|mention)(s|_|$)/.test(request.args.action));
      if (!messages) return [];
      // Every class the owner can name for a send is checked, so a deny on any of them stops it.
      return request.args.service === "github" && /comment/.test(request.args.action)
        ? ["post_github_comment", "send_message"] : ["send_message", "message_external"];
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
export function createRabbitActionGate(policy: RabbitActionPolicy, options: { enabled(): Promise<boolean>; paused?: RabbitPauseReader }) {
  return {
    /** FR-35 pause at runtime. A read failure counts as paused; a missing ledger means no rabbit is paused. */
    async isPaused(binding: PiRuntimeBinding): Promise<boolean> {
      if (isManagedPiBinding(binding) || !options.paused || !(await options.enabled())) return false;
      try {
        return await options.paused(binding.ownerId, binding.botId);
      } catch (error: unknown) {
        if (isUndefinedTable(error)) return false;
        console.warn("[rabbits] pause state unavailable", error instanceof Error ? error.name : "UnknownError");
        return true;
      }
    },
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
