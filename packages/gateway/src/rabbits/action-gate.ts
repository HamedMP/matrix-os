import { BotInteractionPayloadSchema, type BotToolRequest } from "@matrix-os/contracts";
import { BotBrokerActionError } from "../bots/broker-actions.js";
import { githubActionFromApproval } from "../bots/github-developer-tools.js";
import { effectOf, integrationCallFromApproval } from "../bots/integration-tools.js";
import { getAction } from "../integrations/registry.js";
import { isManagedPiBinding, type PiRuntimeBinding } from "../bots/runtime-registry.js";
import type { RabbitActionDecision, RabbitActionPolicy, RabbitEffectSnapshot } from "./action-policy.js";

/** Reads whether a rabbit is paused now (`paused_until` in the future). */
export type RabbitPauseReader = (ownerId: string, botId: string) => Promise<boolean>;

/**
 * What a rabbit rule is read from: the capability and its arguments. A whole tool request qualifies, and so does a
 * concrete tool that holds only the arguments of its own capability.
 */
export type RabbitActionRequest = BotToolRequest extends infer Request
  ? Request extends BotToolRequest ? Pick<Request, "capability" | "args"> : never : never;

/** A parameter that tells the provider whether to notify other people (`sendUpdates`, `sendNotifications`, `notify`). */
const NOTIFY_PARAM = /^(send|notify)/i;
/** A parameter that lists the other people a write puts something in front of. */
const PEOPLE_PARAM = /^(attendees|invitees|guests|recipients)$/i;

/**
 * Whether a connector write reaches other people through its parameters rather than its name: a calendar event with
 * guests, or any change the provider is told to notify people about. Read from the parameters the action declares
 * and the ones the call carries, so a call that leaves a declared notify flag out is not read as silent. Only an
 * explicit `false` or `"none"` flag and an absent or empty guest list are silent; every other shape is a message.
 */
function notifiesOthers(declared: Readonly<Record<string, unknown>>, params: unknown): boolean {
  // The connector refuses parameters that are not an object; until it has, the gate cannot call them silent.
  if (typeof params !== "object" || params === null || Array.isArray(params)) return true;
  const given = params as Readonly<Record<string, unknown>>;
  for (const name of new Set([...Object.keys(declared), ...Object.keys(given)])) {
    const value = Object.hasOwn(given, name) ? given[name] : undefined;
    if (NOTIFY_PARAM.test(name) && value !== false && value !== "none") return true;
    if (PEOPLE_PARAM.test(name) && value !== undefined && !(Array.isArray(value) && value.length === 0)) return true;
  }
  return false;
}

/**
 * FR-16 rabbit action classes a bot tool call touches. Empty for reads and for
 * local workspace steps that no rabbit rule names (clone, branch, commit).
 */
export function rabbitActionsFor(request: RabbitActionRequest): string[] {
  switch (request.capability) {
    case "github.developer":
      // push and pull_request only act on a `matrix/*` branch (the service refuses any other current branch) and the
      // tool has no merge action, so no tool call reaches push_main or merge_pr today and neither is mapped here.
      return request.args.action === "push" || request.args.action === "pull_request" ? ["push_code"] : [];
    case "integration.call": {
      const effect = effectOf(request.args.service, request.args.action);
      // Anything that reaches other people counts as a message, whatever the provider calls it (Linear comment_issue too).
      // A calendar invitation, update or cancellation has no such name and still emails people, so its parameters count too.
      const messages = effect === "send" || (effect === "write" && (/(^|_)(comment|reply|post|publish|message|invite|email|mention)(s|_|$)/.test(request.args.action)
        || notifiesOthers(getAction(request.args.service, request.args.action)?.params ?? {}, request.args.params)));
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

/**
 * The rabbit action classes of the call a pending approval asks about, read back from the approval the tool stored
 * (never from a client). Empty when the approval is not a private tool call this module can read, so nothing is
 * ever granted on a guess.
 */
export function rabbitActionsForApproval(payload: unknown): string[] {
  const parsed = BotInteractionPayloadSchema.safeParse(payload);
  if (!parsed.success || parsed.data.kind !== "approval" || parsed.data.audience !== "direct") return [];
  const approval = parsed.data;
  if (approval.tool === "github.developer") {
    const args = githubActionFromApproval(approval.preview);
    return args ? rabbitActionsFor({ capability: "github.developer", args }) : [];
  }
  if (approval.tool === "integration.call") {
    const call = integrationCallFromApproval(approval);
    return call ? rabbitActionsFor({ capability: "integration.call", args: { ...call, connectionId: "" } } as RabbitActionRequest) : [];
  }
  return [];
}

/**
 * Capabilities whose own preflight asks the owner to approve the exact call (a bot_approvals row) before any effect:
 * github.developer for every action but status, integration.call for every write and send. An `ask` rule is left to
 * that approval. Every other capability with an action class (artifact.write today) has no approval step, so an `ask`
 * for it is refused until one exists (#4212). A newly mapped capability is refused on `ask` until it is listed here.
 */
const ASKS_OWNER_ITSELF: ReadonlySet<BotToolRequest["capability"]> = new Set(["github.developer", "integration.call"]);

function isUndefinedTable(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "42P01";
}

/**
 * FR-35 pause as every runtime path reads it (broker tool and model calls, the routine scheduler): never paused while
 * rabbits are off, a missing ledger means no rabbit is paused, and any other read failure counts as paused.
 */
export function createRabbitPauseCheck(options: { enabled(): Promise<boolean>; paused?: RabbitPauseReader }): RabbitPauseReader {
  return async (ownerId, botId) => {
    if (!options.paused || !(await options.enabled())) return false;
    try {
      return await options.paused(ownerId, botId);
    } catch (error: unknown) {
      if (isUndefinedTable(error)) return false;
      console.warn("[rabbits] pause state unavailable", error instanceof Error ? error.name : "UnknownError");
      return true;
    }
  };
}

/**
 * The broker-side rabbit gate: refuses a tool call before any effect when the
 * rabbit's effective rule for one of its action classes is `deny` (org deny,
 * owner rule or override), or is `ask` and nothing would ask the owner. An
 * `ask` on a capability with its own approval flow, and every `allow`, pass
 * through, so the gate only ever adds refusals.
 */
export function createRabbitActionGate(
  policy: Pick<RabbitActionPolicy, "decide"> & Partial<Pick<RabbitActionPolicy, "snapshot" | "standing">>,
  options: { enabled(): Promise<boolean>; paused?: RabbitPauseReader },
) {
  const paused = createRabbitPauseCheck(options);
  /** Refuses a call from the rules of its action classes: a deny on any of them, else an ask nothing would put to the owner. */
  function refuse(request: RabbitActionRequest, decisions: readonly RabbitActionDecision[]): void {
    if (decisions.some(decision => decision.rule === "deny")) throw new BotBrokerActionError("denied");
    // Only a bot with a rabbit profile is held to `ask`: without one the rule is the ask_all fallback, and a bot
    // that is not a rabbit keeps working as it did before rabbits existed. `not_granted` rather than `denied`: the
    // owner can allow it (autonomy level or an allow rule), and the worker tells the rabbit to ask them.
    if (!ASKS_OWNER_ITSELF.has(request.capability) && decisions.some(decision => decision.rule === "ask" && decision.profiled)) {
      throw new BotBrokerActionError("not_granted");
    }
  }
  const gate = {
    /** FR-35 pause at runtime. A read failure counts as paused; a missing ledger means no rabbit is paused. */
    async isPaused(binding: PiRuntimeBinding): Promise<boolean> {
      return isManagedPiBinding(binding) ? false : paused(binding.ownerId, binding.botId);
    },
    async assert(binding: PiRuntimeBinding, request: RabbitActionRequest): Promise<void> {
      if (isManagedPiBinding(binding)) return;
      const actions = rabbitActionsFor(request);
      if (actions.length === 0 || !(await options.enabled())) return;
      const decisions: RabbitActionDecision[] = [];
      for (const action of actions) {
        try {
          decisions.push(await policy.decide({ ownerId: binding.ownerId, botId: binding.botId, action }));
        } catch (error: unknown) {
          // No rabbit ledger yet means no rabbit rows, so no bot has a rabbit rule to enforce.
          if (isUndefinedTable(error)) continue;
          // Any other read failure refuses: a deny we cannot read must not become an allow.
          console.warn("[rabbits] action policy unavailable", error instanceof Error ? error.name : "UnknownError");
          throw new BotBrokerActionError("unavailable");
        }
      }
      refuse(request, decisions);
    },
    /**
     * R.10 "Grant and continue": whether the owner's standing Allow for this rabbit answers the call, so the tool
     * does not ask about it again. Only for a rabbit's own private run. Anything unreadable is "no": the tool then
     * asks, as it does without a standing rule.
     */
    async standing(binding: PiRuntimeBinding, request: RabbitActionRequest): Promise<boolean> {
      if (isManagedPiBinding(binding) || binding.group || !policy.standing) return false;
      const actions = rabbitActionsFor(request);
      try {
        if (actions.length === 0 || !(await options.enabled())) return false;
        return await policy.standing({ ownerId: binding.ownerId, botId: binding.botId, actions });
      } catch (error: unknown) {
        if (!isUndefinedTable(error)) console.warn("[rabbits] standing rule unavailable", error instanceof Error ? error.name : "UnknownError");
        return false;
      }
    },
    /**
     * The final effect guard. The broker and the startup wrapper check before the concrete tool starts, but the tool
     * then does slow work of its own (claims an approval and re-reads its grant, re-reads a repository, stages a
     * file), and the owner can deny the action or pause the rabbit meanwhile. Each tool is registered with this and
     * calls it last, right before its external effect. Pause is `not_granted`, a deny is `denied`, and a guard that
     * cannot answer is `unavailable`: always a refusal, because nothing has been dispatched yet.
     */
    async assertEffect(binding: PiRuntimeBinding, request: RabbitActionRequest): Promise<void> {
      try {
        if (!policy.snapshot) {
          // A policy that cannot answer in one read (a test double) is asked for pause and rules in turn.
          if (await gate.isPaused(binding)) throw new BotBrokerActionError("not_granted");
          await gate.assert(binding, request);
          return;
        }
        if (isManagedPiBinding(binding) || !(await options.enabled())) return;
        const actions = rabbitActionsFor(request);
        // Pause and every rule come from one read of the profile row, and nothing is awaited after it: a pause or a
        // deny is either in that row and refused here, or committed after the guard answered. Reading them apart
        // would let a pause commit between the reads and go unseen.
        let state: RabbitEffectSnapshot;
        try {
          state = await policy.snapshot({ ownerId: binding.ownerId, botId: binding.botId, actions });
        } catch (error: unknown) {
          // No rabbit ledger yet means no rabbit rows: nothing is paused and no bot has a rabbit rule.
          if (isUndefinedTable(error)) return;
          throw error;
        }
        if (state.paused) throw new BotBrokerActionError("not_granted");
        refuse(request, state.rules.map(rule => ({ rule, profiled: state.profiled })));
      } catch (error: unknown) {
        if (error instanceof BotBrokerActionError) throw error;
        console.warn("[rabbits] effect guard unavailable", error instanceof Error ? error.name : "UnknownError");
        throw new BotBrokerActionError("unavailable");
      }
    },
  };
  return gate;
}
