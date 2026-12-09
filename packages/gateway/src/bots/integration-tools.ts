import { employeeMessage } from "../integrations/employee-mail.js";
import type { EmployeeMailboxes } from "../rabbits/mailboxes.js";
import type {BotExecutor} from "./repositories/shared.js";
/**
 * Integration tools for bots (spec 536, research R5, technical-design
 * "Computer and Tool Boundaries"). A bot uses an account only through a
 * live grant for the exact service, account, audience, and effect, and only
 * for effects its recipe declares. Reads run on the read-only route. A write
 * or send needs the owner's approval of that exact call: the first attempt
 * asks, and after approval a later run of the same task claims it once.
 *
 * When access is missing the gateway asks the owner itself (an account
 * choice among connected accounts, or a connection request) and the task
 * waits; a request the owner declined is not repeated in the same task. Each
 * request and its Chat event commit together, and no transaction spans a
 * network call.
 */
import { createHash } from "node:crypto";
import { storeBotGmailAttachment } from "./integration-attachment.js";
import { parseSharedGmailAttachmentParams, sharedGmailAttachmentResult } from "./shared-integration-attachment.js";
import type { BotAudience, BotEffect, BotToolRequest, BotToolResult } from "@matrix-os/contracts";
import type { ChatAgentStore } from "../chat/agent-store.js";
import { getAction, getService } from "../integrations/registry.js";
import { BotBrokerActionError, untilAborted } from "./broker-actions.js";
import { publishBotInteractionResolved, type BotStateTransaction, type BotStateTransactions } from "./events.js";
import { BotIntegrationError, type BotIntegrationClient, type BotIntegrationConnection } from "./integration-client.js";
import type { BotRecipeCatalog } from "./recipe-catalog.js";
import { createBotApprovalsRepository } from "./repositories/approvals.js";
import { createBotGrantsRepository, type BotGrantRecord } from "./repositories/grants.js";
import { createBotInteractionsRepository } from "./repositories/interactions.js";
import { BotStateError, newBotStateId } from "./repositories/shared.js";
import type { BotRuntimeBinding } from "./runtime-registry.js";

const audienceFor = (binding: BotRuntimeBinding): BotAudience => binding.group ? `group:${binding.chatId}` : "direct";
const APPROVAL_TOOL = "integration.call";
const REQUEST_LIFETIME_MS = 24 * 60 * 60_000;
const CONNECT_LIFETIME_MS = 15 * 60_000;
const MAX_RESULT_CHARS = 60 * 1024;
const MAX_PREVIEW_CHARS = 3_000;
const MAX_ACCOUNT_OPTIONS = 10;
const SOURCE_CHECK_TIMEOUT_MS = 5_000;

type CallArgs = Extract<BotToolRequest, { capability: "integration.call" }>["args"];
type InventoryArgs = Extract<BotToolRequest, { capability: "integration.inventory" }>["args"];

function text(value: string): BotToolResult {
  const content: Array<{ type: "text"; text: string }> = [];
  for (let index = 0; index < Math.max(1, value.length) && content.length < 4; index += 60 * 1024) {
    content.push({ type: "text", text: value.slice(index, index + 60 * 1024) });
  }
  return { ok: true, content };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** A write whose action sends something to other people is a `send`. */
export function effectOf(service: string, action: string): BotEffect | undefined {
  const definition = getAction(service, action);
  if (!definition) return undefined;
  if (definition.risk === "read") return "read";
  return /(^|_)(send|reply|post|publish)(_|$)/.test(action) ? "send" : "write";
}

export function approvalDigest(args: Pick<CallArgs, "service" | "action" | "connectionId" | "params">): string {
  return createHash("sha256").update(canonicalJson({
    service: args.service, action: args.action, connectionId: args.connectionId, params: args.params,
  })).digest("hex");
}

function serviceName(service: string): string {
  return getService(service)?.name ?? service;
}

/** What the owner reads when asked to approve a write or send: the whole call, in one fixed shape. */
export function integrationApprovalPreview(args: Pick<CallArgs, "service" | "action" | "params">, accountLabel: string): string {
  return `${serviceName(args.service)}: ${args.action} on "${accountLabel}" with ${canonicalJson(args.params)}`;
}

/**
 * Reads a stored approval back into the call it was asked for (the reverse of `integrationApprovalPreview`), or null
 * when it is not one. The service and the account label come from the approval itself, so the preview is matched
 * against those exact words and nothing in the parameters can be read as the action.
 */
export function integrationCallFromApproval(approval: { account?: { service: string; label: string }; preview: string }):
  Pick<CallArgs, "service" | "action" | "params"> | null {
  if (!approval.account) return null;
  const { service, label } = approval.account;
  const head = `${serviceName(service)}: `;
  if (!approval.preview.startsWith(head)) return null;
  const rest = approval.preview.slice(head.length);
  const action = /^[A-Za-z0-9_.-]{1,128}/.exec(rest)?.[0];
  const middle = ` on "${label}" with `;
  if (!action || !rest.startsWith(middle, action.length) || !getAction(service, action)) return null;
  try {
    return { service, action, params: JSON.parse(rest.slice(action.length + middle.length)) as CallArgs["params"] };
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function createBotIntegrationTools(deps: {
  client: BotIntegrationClient;
  mailboxes?: Pick<EmployeeMailboxes, "current" | "execute">;
  homePath?: string;
  transact: BotStateTransactions;
  recipes: BotRecipeCatalog;
  resolveProcedure?(ownerId: string, agent: import("@matrix-os/contracts").ChatAgent): Promise<import("./recipe-catalog.js").BotRecipe>;
  agents: Pick<ChatAgentStore, "get">;
  /** Live source check at the last local checkpoint before service invocation. */
  assertSource?: (binding: BotRuntimeBinding, signal?: AbortSignal, executor?: BotExecutor) => Promise<void>;
  assertSharedAttachmentSource?: (binding: BotRuntimeBinding, signal: AbortSignal) => Promise<void>;
  /**
   * Final effect guard (rabbit deny and pause), read last: after the approval claim and the grant revalidation,
   * with only the provider call after it. It refuses with a BotBrokerActionError.
   */
  assertEffect?: (binding: BotRuntimeBinding, args: CallArgs, signal?: AbortSignal) => Promise<void>;
  /**
   * Whether the owner's standing rule for this rabbit already allows this call (R.10 "Grant and continue"), so it is
   * not asked about again. Every other check still runs, the final effect guard included.
   */
  standing?: (binding: BotRuntimeBinding, args: CallArgs) => Promise<boolean>;
  now?: () => Date;
}) {
  const now = () => deps.now?.() ?? new Date();

  async function qualifySource(binding: BotRuntimeBinding, signal?: AbortSignal, sharedAttachment = false, executor?: BotExecutor) {
    if (!deps.assertSource && !sharedAttachment) return;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), SOURCE_CHECK_TIMEOUT_MS);
    const bounded = AbortSignal.any([deadline.signal, ...(signal ? [signal] : [])]);
    try {
      if (bounded.aborted) throw new BotBrokerActionError("timeout");
      if (deps.assertSource) await untilAborted(executor ? deps.assertSource(binding, bounded, executor) : deps.assertSource(binding, bounded), bounded);
      if (sharedAttachment) {
        if (!deps.assertSharedAttachmentSource) throw new BotBrokerActionError("unavailable");
        await untilAborted(deps.assertSharedAttachmentSource(binding, bounded), bounded);
      }
      if (bounded.aborted) throw new BotBrokerActionError("timeout");
    } catch (error: unknown) {
      if (bounded.aborted) throw new BotBrokerActionError("timeout");
      throw error;
    } finally { clearTimeout(timer); }
  }

  /** The effects the bot's recipe declares for a service; nothing for an undeclared service. */
  async function declaredEffects(ownerId: string, botId: string, service: string): Promise<readonly BotEffect[]> {
    const agent = await deps.agents.get({ type: "personal", ownerId }, botId);
    if (!agent?.recipeRef) return [];
    try {
      return (deps.resolveProcedure ? await deps.resolveProcedure(ownerId, agent) : deps.recipes.resolve(agent.recipeRef)).integrations.find((entry) => entry.service === service)?.effects ?? [];
    } catch (error: unknown) {
      console.warn("[bots] recipe unavailable for grants:", error instanceof Error ? error.name : "UnknownError");
      return [];
    }
  }

  async function inventory(ownerId: string, signal?: AbortSignal): Promise<BotIntegrationConnection[]> {
    try {
      return await deps.client.inventory(ownerId, signal);
    } catch (error: unknown) {
      if (error instanceof BotIntegrationError) throw new BotBrokerActionError("unavailable");
      throw error;
    }
  }

  /**
   * Asks the owner for access in this task, once. Answers with what the bot
   * should do next; the task waits while the request is open.
   */
  async function requestAccess(tx: BotStateTransaction, binding: BotRuntimeBinding, service: string, effects: readonly BotEffect[], connected: readonly BotIntegrationConnection[]): Promise<string> {
    const interactions = createBotInteractionsRepository(tx.db);
    const at = now();
    const earlier = await tx.db.selectFrom("bot_interactions").select(["kind", "status", "expires_at"])
      .where("owner_id", "=", binding.ownerId).where("task_id", "=", binding.taskId)
      .where("kind", "in", ["account_choice", "connect_request"])
      .where(({ eb, ref }) => eb(ref("payload", "->>").key("service" as never), "=", service))
      .execute();
    if (earlier.some((row) => row.status === "resolved" || row.status === "cancelled")) {
      return `The owner did not give access to ${serviceName(service)} in this task. Continue without it and do not ask again.`;
    }
    if (earlier.some((row) => row.status === "pending" && new Date(row.expires_at).getTime() > at.getTime())) {
      return `The owner has not answered the access request for ${serviceName(service)} yet. End your turn now.`;
    }
    const expiresAt = (lifetime: number) => new Date(at.getTime() + lifetime).toISOString();
    const options = connected.filter((connection) => connection.service === service).slice(0, MAX_ACCOUNT_OPTIONS);
    const payload = options.length >= 1
      ? { kind: "account_choice" as const, service, access: [...effects], options: options.map((option) => ({ connectionId: option.connectionId, label: option.label })) }
      : {
        kind: "connect_request" as const, service, access: [...effects],
        benefit: `This bot needs ${effects.join(" and ")} access to ${serviceName(service)} to continue this task.`,
        connectRequestId: newBotStateId("cr"),
      };
    try {
      const { interaction, expired } = await interactions.create({
        ownerId: binding.ownerId, botId: binding.botId, chatId: binding.chatId, taskId: binding.taskId,
        sourceRunId: binding.runId, kind: payload.kind, payload, responderActorId: binding.ownerId, blocking: true,
        expiresAt: expiresAt(payload.kind === "connect_request" ? CONNECT_LIFETIME_MS : REQUEST_LIFETIME_MS), now: at.toISOString(),
      }, tx.db);
      for (const overdue of expired) await publishBotInteractionResolved(tx, overdue);
      await tx.publish(interaction.chatId, "interaction.requested", {
        interactionId: interaction.interactionId, chatId: interaction.chatId, agentId: interaction.botId,
        kind: interaction.kind, blocking: true, expiresAt: interaction.expiresAt, revision: interaction.revision,
      });
    } catch (error: unknown) {
      // Another blocking request is already open for this task.
      if (error instanceof BotStateError && error.code === "conflict") return "The owner already has a request from you open. End your turn now.";
      if (error instanceof BotStateError && error.code === "capacity_exceeded") throw new BotBrokerActionError("budget_exhausted");
      throw error;
    }
    return payload.kind === "account_choice"
      ? `The owner has been asked which ${serviceName(service)} account to use. End your turn now; the answer arrives as their next message.`
      : `The owner has been asked to connect ${serviceName(service)}. End your turn now; you will hear back when it is connected.`;
  }

  /** Claims an approval of this exact call, or asks for one. */
  async function approved(binding: BotRuntimeBinding, args: CallArgs, grant: Pick<BotGrantRecord, "accountLabel" | "revision">, preview: string): Promise<{ approved: true } | { approved: false; message: string }> {
    const argsHash = approvalDigest(args);
    const account = `${args.service}:${grant.accountLabel}`.slice(0, 256);
    const policy = { taskId: binding.taskId, tool: APPROVAL_TOOL, argsHash, account, audience: audienceFor(binding), policyRevision: grant.revision };
    const at = now();
    return deps.transact(binding.ownerId, async (tx) => {
      const approvals = createBotApprovalsRepository(tx.db);
      const open = await approvals.findOpen({ ownerId: binding.ownerId, taskId: binding.taskId, tool: APPROVAL_TOOL, argsHash, now: at.toISOString() }, tx.db);
      if (open?.status === "denied") {
        return { approved: false as const, message: "The owner declined this action in this task. Continue without it and do not ask again." };
      }
      if (open?.status === "approved") {
        const claim = await approvals.claim({ ownerId: binding.ownerId, approvalId: open.approvalId, ...policy, now: at.toISOString() }, tx.db);
        if (claim.status === "claimed") return { approved: true as const };
      } else if (open?.status === "pending") {
        return { approved: false as const, message: "The owner has not decided on this action yet. End your turn now." };
      }
      try {
        const { interaction, expired } = await createBotInteractionsRepository(tx.db).create({
          ownerId: binding.ownerId, botId: binding.botId, chatId: binding.chatId, taskId: binding.taskId, kind: "approval",
          payload: {
            kind: "approval", tool: APPROVAL_TOOL, argsDigest: argsHash,
            account: { service: args.service, label: grant.accountLabel }, audience: audienceFor(binding), preview, policyRevision: grant.revision,
          },
          sourceRunId: binding.runId, responderActorId: binding.ownerId, blocking: true,
          expiresAt: new Date(at.getTime() + REQUEST_LIFETIME_MS).toISOString(), now: at.toISOString(),
        }, tx.db);
        await approvals.create({
          ownerId: binding.ownerId, approvalId: interaction.interactionId, botId: binding.botId, runId: binding.runId, ...policy,
          expiresAt: interaction.expiresAt, now: at.toISOString(),
        }, tx.db);
        for (const overdue of expired) await publishBotInteractionResolved(tx, overdue);
        await tx.publish(interaction.chatId, "interaction.requested", {
          interactionId: interaction.interactionId, chatId: interaction.chatId, agentId: interaction.botId,
          kind: "approval", blocking: true, expiresAt: interaction.expiresAt, revision: interaction.revision,
        });
      } catch (error: unknown) {
        if (error instanceof BotStateError && error.code === "conflict") {
          return { approved: false as const, message: "The owner already has a request from you open. End your turn now." };
        }
        throw error;
      }
      return { approved: false as const, message: `The owner has been asked to approve: ${preview}\nEnd your turn now; their decision arrives as their next message.` };
    });
  }

  return {
    /** Dedicated workflows ask for their exact declared effects without executing a phantom integration call. */
    async ensureAccess(binding: BotRuntimeBinding, service: string, effects: readonly BotEffect[], signal?: AbortSignal): Promise<BotToolResult | null> {
      // Dedicated access workflows use the private owner's approval channel.
      if (binding.group) throw new BotBrokerActionError("denied");
      const declared = await declaredEffects(binding.ownerId, binding.botId, service);
      if (effects.some(effect => !declared.includes(effect))) throw new BotBrokerActionError("not_granted");
      const connected = await inventory(binding.ownerId, signal);
      const grants = await deps.transact(binding.ownerId, tx => createBotGrantsRepository(tx.db).listLive({
        ownerId: binding.ownerId, botId: binding.botId, audience: audienceFor(binding), now: now().toISOString(),
      }, tx.db));
      const usable = grants.filter(grant => grant.service === service && effects.every(effect => grant.effects.includes(effect))
        && connected.filter(account => account.service === service && account.label === grant.accountLabel).length === 1
        && connected.some(account => account.service === service && account.connectionId === grant.connectionId && account.label === grant.accountLabel));
      if (usable.length === 1) return null;
      return text(await deps.transact(binding.ownerId, tx => requestAccess(tx, binding, service, effects, connected)));
    },

    /** `integration.inventory`: what the bot may use, per declared service. */
    async inventory(binding: BotRuntimeBinding, args: InventoryArgs, signal?: AbortSignal): Promise<BotToolResult> {
      const agent = await deps.agents.get({ type: "personal", ownerId: binding.ownerId }, binding.botId);
      let integrations: ReadonlyArray<{ service: string; effects: readonly BotEffect[]; required: boolean }> = [];
      if (agent?.recipeRef) {
        try {
          integrations = (deps.resolveProcedure ? await deps.resolveProcedure(binding.ownerId, agent) : deps.recipes.resolve(agent.recipeRef)).integrations;
        } catch (error: unknown) {
          console.warn("[bots] recipe unavailable for inventory:", error instanceof Error ? error.name : "UnknownError");
        }
      }
      if (args.service) integrations = integrations.filter((entry) => entry.service === args.service);
      if (integrations.length === 0) return text("This bot has no connected services for this task.");
      const connected = await inventory(binding.ownerId, signal);
      const grants = await deps.transact(binding.ownerId, (tx) => createBotGrantsRepository(tx.db).listLive({
        ownerId: binding.ownerId, botId: binding.botId, audience: audienceFor(binding), now: now().toISOString(),
      }, tx.db));
      const available: typeof integrations[number][] = [];
      let skippedDeclined = false;
      for (const entry of integrations) {
        const { service, effects, required } = entry;
        const usable = grants.some((grant) => grant.service === service && effects.every((effect) => grant.effects.includes(effect))
          && connected.filter((connection) => connection.service === service && connection.label === grant.accountLabel).length === 1
          && connected.some((connection) => connection.service === service && connection.connectionId === grant.connectionId && connection.label === grant.accountLabel));
        if (!usable && !binding.group && !args.service) {
          const declined = await deps.transact(binding.ownerId, async (tx) => Boolean(await tx.db.selectFrom("bot_interactions")
            .select("interaction_id").where("owner_id", "=", binding.ownerId).where("task_id", "=", binding.taskId)
            .where("kind", "in", ["account_choice", "connect_request"]).where("status", "in", ["resolved", "cancelled"])
            .where(({ eb, ref }) => eb(ref("payload", "->>").key("service" as never), "=", service))
            .executeTakeFirst()));
          if (declined) { skippedDeclined = true; continue; }
        }
        if (!usable && !binding.group && (required || args.service)) {
          return text(await deps.transact(binding.ownerId, (tx) => requestAccess(tx, binding, service, effects, connected)));
        }
        available.push(entry);
      }
      if (available.length === 0) return text("The owner did not give access to these services in this task. Continue without them and do not ask again.");
      const lines = available.map(({ service }) => {
        const granted = grants.filter((grant) => grant.service === service
          && connected.filter((connection) => connection.service === service && connection.label === grant.accountLabel).length === 1
          && connected.some((connection) => connection.service === service && connection.connectionId === grant.connectionId && connection.label === grant.accountLabel));
        if (granted.length > 0) {
          return `${serviceName(service)} (${service}): ${granted.map((grant) =>
            `account "${grant.accountLabel}", connection ${grant.connectionId}, allowed: ${grant.effects.join(", ")}`).join("; ")}`;
        }
        const count = connected.filter((connection) => connection.service === service).length;
        return `${serviceName(service)} (${service}): ${!binding.group && count > 0 ? "connected, but this bot has no access yet" : "not connected"}`;
      });
      if (skippedDeclined) lines.push("The owner did not give access to another service in this task. Continue without it and do not ask again.");
      return text(lines.join("\n"));
    },

    /** `integration.call`: one action on a granted account. */
    async call(binding: BotRuntimeBinding, args: CallArgs, signal?: AbortSignal): Promise<BotToolResult> {
      if (args.connectionId.startsWith("employee_mailbox_")) {
        const mail = deps.mailboxes;
        if (!mail || binding.group || binding.requestClass !== "interactive") throw new BotBrokerActionError("denied");
        const state = await mail.current(binding.ownerId, binding.botId);
        if (!state?.binding || args.connectionId !== `employee_mailbox_${state.revision}` || args.service !== state.binding.service) throw new BotBrokerActionError("not_granted");
        const guard = async (s: AbortSignal) => {
          await qualifySource(binding, s);
          await deps.assertEffect?.(binding, args, s);
        };
        let message = null;
        if (args.action === "send_employee_mail" && state.binding.send) {
          const parsed = employeeMessage.safeParse(args.params);
          if (!parsed.success) throw new BotBrokerActionError("invalid_arguments");
          message = parsed.data;
          const preview = `Send from ${state.binding.address} to ${message.to}\nSubject: ${message.subject}\n\n${message.body}`;
          const decision = await approved(binding, args, { accountLabel: "Employee mailbox", revision: state.revision }, preview);
          if (!decision.approved) return text(decision.message);
        } else if (args.action !== "list_messages" || Object.keys(args.params).length) throw new BotBrokerActionError("denied");
        const bounded = AbortSignal.any([AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]);
        await guard(bounded);
        return text(JSON.stringify(await mail.execute(binding.ownerId, binding.botId, state.revision, message, bounded, guard)));
      }
      const attachment = binding.group && args.service === "gmail" && args.action === "get_attachment"
        ? parseSharedGmailAttachmentParams(args.params) : undefined;
      if (attachment && !deps.assertSharedAttachmentSource) throw new BotBrokerActionError("unavailable");
      const effect = effectOf(args.service, args.action);
      if (!effect) throw new BotBrokerActionError("invalid_arguments");
      // Group effects need an explicit group approval flow; the private owner prompt is never reused.
      if (binding.group && effect !== "read") throw new BotBrokerActionError("denied");
      const declared = await declaredEffects(binding.ownerId, binding.botId, args.service);
      // A bot never exceeds what its recipe declares for a service.
      if (!declared.includes(effect)) throw new BotBrokerActionError("denied");
      const connected = await inventory(binding.ownerId, signal);
      const at = now().toISOString();
      const grant = await deps.transact(binding.ownerId, (tx) => createBotGrantsRepository(tx.db).findUsable({
        ownerId: binding.ownerId, botId: binding.botId, service: args.service, connectionId: args.connectionId,
        audience: audienceFor(binding), effect, now: at,
      }, tx.db));
      const account = connected.filter((connection) => connection.service === args.service && connection.label === grant?.accountLabel);
      if (!grant || account.length !== 1 || account[0]!.connectionId !== args.connectionId) {
        if (binding.group) throw new BotBrokerActionError("not_granted");
        return text(await deps.transact(binding.ownerId, (tx) => requestAccess(tx, binding, args.service, declared, connected)));
      }
      if (effect !== "read" && !(await deps.standing?.(binding, args))) {
        const preview = integrationApprovalPreview(args, grant.accountLabel);
        if (preview.length > MAX_PREVIEW_CHARS) throw new BotBrokerActionError("invalid_arguments");
        const decision = await approved(binding, args, grant, preview);
        if (!decision.approved) return text(decision.message);
      }
      const revalidateAccess = async () => {
        await qualifySource(binding, signal, attachment !== undefined);
        await deps.transact(binding.ownerId, async (tx) => {
          const live = await createBotGrantsRepository(tx.db).findUsable({
            ownerId: binding.ownerId, botId: binding.botId, service: args.service, connectionId: args.connectionId,
            audience: audienceFor(binding), effect, now: now().toISOString(), lockForDispatch: true,
          }, tx.db);
          if (!live || live.grantId !== grant.grantId || live.revision !== grant.revision || live.accountLabel !== grant.accountLabel) {
            throw new BotBrokerActionError("not_granted");
          }
          // Recheck source changes during the grant read while its row lock
          // prevents revocation/revision updates. This is the joint authority
          // checkpoint; commit/release precedes any network transport.
          await qualifySource(binding, signal, attachment !== undefined, tx.db);
          if (live.expiresAt && Date.parse(live.expiresAt) <= now().getTime()) {
            throw new BotBrokerActionError("not_granted");
          }
        });
      };
      await revalidateAccess();
      // The owner may have denied this action or paused the rabbit while the approval was claimed and the grant
      // re-read. Outside the try below: a refusal here is decided before any provider call.
      await deps.assertEffect?.(binding, args, signal);
      const { assertEffect } = deps;
      try {
        const result = await deps.client.call(binding.ownerId, {
          service: args.service, action: args.action, label: grant.accountLabel, connectionId: grant.connectionId, params: attachment?.params ?? args.params, read: effect === "read",
          ...(assertEffect ? { beforeSend: (bounded: AbortSignal) => assertEffect(binding, args, bounded) } : {}),
        }, signal);
        if (attachment) {
          // A read may finish after grant, canonical root or source revocation. Expose no bytes until refreshed.
          await revalidateAccess();
          return sharedGmailAttachmentResult(result.data, attachment.chunk);
        }
        if (args.service === "gmail" && args.action === "get_attachment") {
          const reference = await storeBotGmailAttachment(deps.homePath, binding, result.data, signal);
          return text(JSON.stringify(reference));
        }
        const body = JSON.stringify(result.data) ?? "null";
        const shown = body.length > MAX_RESULT_CHARS ? `${body.slice(0, MAX_RESULT_CHARS)}\n[${body.length - MAX_RESULT_CHARS} characters left out.]` : body;
        return text(result.summary ? `${result.summary}\n\n${shown}` : shown);
      } catch (error: unknown) {
        if (!(error instanceof BotIntegrationError)) throw error;
        // Preserve post-dispatch uncertainty for the broker's effect_unknown
        // checkpoint. BotBrokerActionError is reserved for definite refusals.
        if (error.effectUnknown) throw error;
        if (signal?.aborted) throw new BotBrokerActionError("timeout");
        if (error.code === "denied") throw new BotBrokerActionError("denied");
        if (error.code === "missing") throw new BotBrokerActionError("not_granted");
        if (error.code === "invalid") throw new BotBrokerActionError("invalid_arguments");
        if (error.code === "resync_required") return text("Gmail history expired. Run a bounded resync before continuing. Keep the prior checkpoint until the replacement finishes; this result does not confirm current mailbox data.");
        throw new BotBrokerActionError("unavailable");
      }
    },

    declaredEffects,
  };
}

export type BotIntegrationTools = ReturnType<typeof createBotIntegrationTools>;
