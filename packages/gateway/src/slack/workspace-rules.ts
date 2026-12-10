import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sql, type Kysely, type QueryExecutorProvider, type Transaction } from "kysely";
import { z } from "zod/v4";
import {
  SLACK_RULE_DRAFT_HEADER, SLACK_RULE_DRAFT_TTL_MINUTES, SlackRuleDraftPreviewSchema, SlackWorkspaceRuleDefinitionSchema,
  SlackWorkspaceRuleIdSchema, SlackWorkspaceRuleSelectionSchema, slackRuleDraftReply, type SlackRuleOperation,
} from "@matrix-os/contracts";
import {
  SlackWorkspaceIdentitySchema, SlackWorkspaceSourceResponseSchema, type SlackWorkspaceSourceRequest,
  type SlackWorkspaceSourceResponse, type SlackWorkspaceSubscriptionRequest,
} from "@matrix-os/contracts/slack-bridge";
import type { OwnerBotDatabase } from "../bots/database.js";
import type { BotRuntimeBinding } from "../bots/runtime-registry.js";
import { hasNonPrivateChatScopeSql, hasOtherBotBindingSql } from "../chat/private-routine-authority.js";
import { permitsSlackRuleInstruction } from "./rule-instruction.js";
import { appendSlackRuleChatNotice } from "./rule-receipt.js";
import { lockSlackRuleChat, type SlackRuleTarget } from "./rules.js";

const WorkspaceRuleSchema = z.strictObject({
  ruleId: SlackWorkspaceRuleIdSchema, revision: z.number().int().positive(),
  ownerId: SlackWorkspaceIdentitySchema.shape.ownerId, runtimeId: SlackWorkspaceIdentitySchema.shape.runtimeId,
  botId: z.string().regex(/^bot_[a-z0-9]{8,64}$/), chatId: z.string().regex(/^chat_[A-Za-z0-9_-]{1,128}$/),
  source: SlackWorkspaceIdentitySchema, sourceId: z.string().regex(/^[a-f0-9]{64}$/),
  bindingCreatedAt: z.string().min(1).max(80), selection: SlackWorkspaceRuleSelectionSchema,
  definition: SlackWorkspaceRuleDefinitionSchema, status: z.enum(["active", "paused", "deleted"]),
  enabledAfter: z.iso.datetime(),
});
export type SlackWorkspaceSummaryRule = z.infer<typeof WorkspaceRuleSchema>;
type Address = { ownerId: string; runtimeId: string; appId: string; teamId: string; sourceId: string };
type Tx = Transaction<OwnerBotDatabase>;
type Origin = { id: string; seq: number; text: string };
type WorkspaceScope = SlackWorkspaceSummaryRule["selection"];
type Preview = Extract<SlackRuleOperation, { operation: "preview_workspace_scope" }>;
type Decision = Extract<SlackRuleOperation, { operation: "confirm" | "cancel_draft" }>;
type Control = Extract<SlackRuleOperation, { operation: "pause" | "resume" | "delete" }>;
const WorkspaceDraftSchema = SlackRuleDraftPreviewSchema.extend({
  workspaceScope: SlackWorkspaceRuleSelectionSchema, definition: SlackWorkspaceRuleDefinitionSchema,
  subscription: z.strictObject({ source: SlackWorkspaceIdentitySchema, sourceId: WorkspaceRuleSchema.shape.sourceId }),
  bindingCreatedAt: WorkspaceRuleSchema.shape.bindingCreatedAt,
  baseRuleId: SlackWorkspaceRuleIdSchema.optional(), baseRevision: z.number().int().positive().optional(),
});
type WorkspaceDraft = z.infer<typeof WorkspaceDraftSchema>;
const destination = "This private Matrix Chat" as const;
const sourceUnavailable = { saved: false, reason: "source_unavailable" } as const;
const scopeUnavailable = { saved: false, activationAvailable: false, reason: "workspace_scope_unavailable" } as const;
const draftUnavailable = { saved: false, reason: "draft_unavailable" } as const;
const confirmationRequired = { saved: false, reason: "explicit_confirmation_required" } as const;
const revisionConflict = { saved: false, reason: "revision_conflict" } as const;
const occupied = { saved: false, reason: "workspace_already_subscribed" } as const;

export async function readWorkspaceRule(db: QueryExecutorProvider, address: Address): Promise<SlackWorkspaceSummaryRule | null> {
  const { rows: [row] } = await sql<{ document: unknown }>`
    SELECT r.document FROM slack_workspace_summary_rules r
    JOIN chats c ON c.id=r.chat_id AND c.owner_id=r.owner_id
    JOIN bot_chat_bindings b ON b.chat_id=r.chat_id AND b.owner_id=r.owner_id AND b.bot_id=r.bot_id
    WHERE r.owner_id=${address.ownerId} AND r.runtime_id=${address.runtimeId} AND r.app_id=${address.appId}
      AND r.team_id=${address.teamId} AND r.source_id=${address.sourceId} AND r.status='active'
      AND b.kind='direct' AND b.removed_at IS NULL AND b.created_at=r.binding_created_at
      AND c.owner_type='personal' AND c.lifecycle='active' AND c.project_id IS NULL AND c.collaboration IS NULL
      AND NOT ${hasOtherBotBindingSql(sql.ref("c.id"), sql.ref("b.bot_id"))}
      AND NOT ${hasNonPrivateChatScopeSql(sql.ref("c.owner_type"), sql.ref("c.owner_id"), sql.ref("c.id"))}
      AND NOT EXISTS (SELECT 1 FROM chat_shares WHERE chat_id=c.id AND expires_at>now())
  `.execute(db);
  return row ? WorkspaceRuleSchema.parse(row.document) : null;
}

async function singleton(tx: Tx, target: SlackRuleTarget, source: SlackWorkspaceSubscriptionRequest["source"]) {
  const { rows: [row] } = await sql<{ document: unknown }>`SELECT document FROM slack_workspace_summary_rules
    WHERE owner_id=${target.ownerId} AND runtime_id=${target.runtimeId} AND app_id=${source.appId} AND team_id=${source.teamId} FOR UPDATE`.execute(tx);
  return row ? WorkspaceRuleSchema.parse(row.document) : null;
}

function publicRule(rule: SlackWorkspaceSummaryRule) {
  return {
    ruleId: rule.ruleId, revision: rule.revision, status: rule.status, teamId: rule.source.teamId,
    workspaceScope: rule.selection, definition: rule.definition, destination, enabledAfter: rule.enabledAfter,
  };
}

export async function listWorkspaceRules(tx: Tx, target: SlackRuleTarget) {
  const { rows } = await sql<{ document: unknown }>`SELECT document FROM slack_workspace_summary_rules
    WHERE owner_id=${target.ownerId} AND bot_id=${target.botId} AND chat_id=${target.chatId} AND runtime_id=${target.runtimeId}
      AND status<>'deleted' ORDER BY rule_id LIMIT 32`.execute(tx);
  return rows.map(row => publicRule(WorkspaceRuleSchema.parse(row.document)));
}

async function recipientEpoch(tx: Tx, target: SlackRuleTarget) {
  await lockSlackRuleChat(tx, target);
  const { rows: [row] } = await sql<{ epoch: string }>`
    SELECT b.created_at::text AS epoch FROM bot_chat_bindings b
    WHERE b.owner_id=${target.ownerId} AND b.bot_id=${target.botId} AND b.chat_id=${target.chatId}
      AND b.kind='direct' AND b.removed_at IS NULL
      AND NOT ${hasOtherBotBindingSql(sql.ref("b.chat_id"), sql.ref("b.bot_id"))}
      AND NOT EXISTS (SELECT 1 FROM chat_shares WHERE chat_id=b.chat_id AND expires_at>now())
  `.execute(tx);
  return row?.epoch;
}

const scopeChannels = (scope: WorkspaceScope) => scope.kind === "selected" ? scope.channels : scope.exclude;
const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const sameRecipient = (rule: SlackWorkspaceSummaryRule, target: SlackRuleTarget, epoch: string) =>
  rule.botId === target.botId && rule.chatId === target.chatId && rule.bindingCreatedAt === epoch;
const newerOwnerMessage = (tx: Tx, target: SlackRuleTarget, origin: Origin) =>
  tx.selectFrom("chat_messages as message")
    .innerJoin("chat_turns as turn", join => join.onRef("turn.input_message_id", "=", "message.id").onRef("turn.chat_id", "=", "message.chat_id"))
    .select("message.id").where("message.chat_id", "=", target.chatId).where("message.seq", ">", origin.seq)
    .where("message.actor_id", "=", target.ownerId).where("message.role", "=", "user").where("message.state", "=", "committed")
    .where("turn.owner_http_input", "=", true).where("turn.client_request_id", "not like", "req\\_answer\\_%")
    .limit(1).executeTakeFirst();

/** Caller holds the singleton row. Rebinding creates a new epoch and cannot restore this one. */
async function originalRecipientStillBound(tx: Tx, rule: SlackWorkspaceSummaryRule) {
  const { rows } = await sql`SELECT 1 FROM bot_chat_bindings WHERE owner_id=${rule.ownerId} AND bot_id=${rule.botId}
    AND chat_id=${rule.chatId} AND kind='direct' AND removed_at IS NULL AND created_at=${rule.bindingCreatedAt}::timestamptz`.execute(tx);
  return rows.length > 0;
}

async function readDraft(tx: Tx, target: SlackRuleTarget) {
  const { rows: [row] } = await sql<{ draft: unknown; origin_message_id: string }>`
    SELECT draft, origin_message_id FROM slack_summary_rule_drafts WHERE chat_id=${target.chatId}
      AND owner_id=${target.ownerId} AND bot_id=${target.botId} AND runtime_id=${target.runtimeId} AND draft ? 'workspaceScope'
  `.execute(tx);
  return row ? { ...WorkspaceDraftSchema.parse(row.draft), originMessageId: row.origin_message_id } : null;
}

async function readIntent(tx: Tx, target: SlackRuleTarget, origin: Origin) {
  const { rows: [intent] } = await sql<{ args_digest: string; receipt: Record<string, unknown> }>`
    SELECT args_digest, receipt FROM slack_summary_rule_intents WHERE owner_id=${target.ownerId} AND message_id=${origin.id}
  `.execute(tx);
  return intent;
}

async function recordIntent(tx: Tx, target: SlackRuleTarget, origin: Origin, args: SlackRuleOperation, receipt: unknown) {
  await sql`INSERT INTO slack_summary_rule_intents(owner_id,message_id,args_digest,receipt)
    VALUES(${target.ownerId},${origin.id},${digest(args)},${JSON.stringify(receipt)}::jsonb)`.execute(tx);
}

function draftPreview(draft: WorkspaceDraft) {
  const { draftId, definition, operation, workspaceScope, source, stateAfterSave, expiresAt } = draft;
  return { draftId, definition, operation, workspaceScope, source, stateAfterSave, expiresAt, destination };
}

function describeDraft(draft: WorkspaceDraft) {
  return { ...draftPreview(draft), saveCommand: slackRuleDraftReply(draft.draftId, "save"),
    cancelCommand: slackRuleDraftReply(draft.draftId, "cancel") };
}

async function writeRule(tx: Tx, rule: SlackWorkspaceSummaryRule, base: SlackWorkspaceSummaryRule | null) {
  const payload = JSON.stringify(rule);
  const changed = base
    ? await sql`UPDATE slack_workspace_summary_rules SET revision=${rule.revision}, status=${rule.status}, document=${payload}::jsonb,
        source_id=${rule.sourceId}, bot_id=${rule.botId}, chat_id=${rule.chatId}, binding_created_at=${rule.bindingCreatedAt}::timestamptz
        WHERE rule_id=${base.ruleId} AND revision=${base.revision} RETURNING rule_id`.execute(tx)
    : await sql`INSERT INTO slack_workspace_summary_rules
        (rule_id,owner_id,runtime_id,app_id,team_id,bot_id,chat_id,binding_created_at,source_id,revision,status,document)
        VALUES (${rule.ruleId},${rule.ownerId},${rule.runtimeId},${rule.source.appId},${rule.source.teamId},${rule.botId},
          ${rule.chatId},${rule.bindingCreatedAt}::timestamptz,${rule.sourceId},${rule.revision},${rule.status},${payload}::jsonb)
        ON CONFLICT (owner_id,runtime_id,app_id,team_id) DO NOTHING RETURNING rule_id`.execute(tx);
  return changed.rows.length === 1;
}

async function namedRule(tx: Tx, target: SlackRuleTarget, ruleId: string) {
  const { rows: [row] } = await sql<{ document: unknown }>`SELECT document FROM slack_workspace_summary_rules
    WHERE owner_id=${target.ownerId} AND runtime_id=${target.runtimeId} AND bot_id=${target.botId}
      AND chat_id=${target.chatId} AND rule_id=${ruleId} FOR UPDATE`.execute(tx);
  return row ? WorkspaceRuleSchema.parse(row.document) : null;
}

async function appendReceipt(tx: Tx, rule: SlackWorkspaceSummaryRule, operation: string, at: string) {
  const receipt = { ...publicRule(rule), state: rule.status, ...rule.definition, source: rule.source.teamId, workspace: true };
  const { message } = await appendSlackRuleChatNotice(tx, rule, `Slack summary rule ${operation} committed.\n${JSON.stringify(receipt)}`, at);
  return { ...receipt, receiptMessageId: message.id };
}

export function createWorkspaceRuleOperations(options: {
  db: Kysely<OwnerBotDatabase>; now: () => Date;
  ownerMessage(tx: Tx, binding: BotRuntimeBinding): Promise<Origin | undefined>;
  hasInRunReply(tx: Tx, binding: BotRuntimeBinding): Promise<boolean>;
  consumedImportedContent(tx: Tx, binding: BotRuntimeBinding): Promise<boolean>;
  workspaceSource?(input: SlackWorkspaceSourceRequest, signal: AbortSignal): Promise<SlackWorkspaceSourceResponse>;
  registerWorkspaceSource?(input: SlackWorkspaceSubscriptionRequest, signal: AbortSignal): Promise<boolean>;
}) {
  async function authorize(tx: Tx, binding: BotRuntimeBinding, target: SlackRuleTarget, instruction: string) {
    const bindingCreatedAt = await recipientEpoch(tx, target);
    if (!bindingCreatedAt || await options.hasInRunReply(tx, binding)) return null;
    const origin = await options.ownerMessage(tx, binding);
    if (!origin || origin.text !== instruction || await options.consumedImportedContent(tx, binding)) return null;
    return { origin, bindingCreatedAt };
  }

  async function lookup(request: SlackWorkspaceSourceRequest, target: SlackRuleTarget, signal: AbortSignal) {
    const parsed = SlackWorkspaceSourceResponseSchema.safeParse(await options.workspaceSource?.(request, signal));
    if (!parsed.success || !parsed.data.available || signal.aborted) return null;
    const { channels: verified, ...source } = parsed.data.source;
    const names = request.channelNames ?? [];
    if (source.ownerId !== target.ownerId || source.runtimeId !== target.runtimeId || request.teamId && source.teamId !== request.teamId
        || verified.length !== names.length || new Set(verified.map(channel => channel.id)).size !== names.length) return null;
    const byName = new Map(verified.map(channel => [channel.name.toLowerCase(), channel]));
    const channels = names.flatMap(name => byName.get(name.toLowerCase()) ?? []);
    return channels.length === names.length ? { channels, subscription: { source, sourceId: digest(source) } } : null;
  }

  async function currentSource(sub: SlackWorkspaceSubscriptionRequest, selection: WorkspaceScope, target: SlackRuleTarget, signal: AbortSignal) {
    const channels = scopeChannels(selection);
    const current = await lookup({ teamId: sub.source.teamId, channelNames: channels.map(channel => channel.name) }, target, signal);
    return current && isDeepStrictEqual(current.subscription.source, sub.source) && current.subscription.sourceId === sub.sourceId
      && isDeepStrictEqual(current.channels, channels);
  }

  async function decide(binding: BotRuntimeBinding, target: SlackRuleTarget, args: Decision, signal: AbortSignal) {
    const inspect = async (tx: Tx) => {
      // Lock the destination before reading the draft so confirm sees concurrent edits.
      const auth = await authorize(tx, binding, target, args.ownerInstruction);
      const draft = await readDraft(tx, target);
      if (!auth) return draft?.draftId === args.draftId ? { reply: confirmationRequired } : {};
      const { origin, bindingCreatedAt } = auth;
      const intent = await readIntent(tx, target, origin);
      if (intent?.receipt.workspace !== true && draft?.draftId !== args.draftId) return {};
      if (intent) {
        if (intent.args_digest !== digest(args)) return { reply: { saved: false, reason: "owner_instruction_already_used" } };
        if (args.operation === "cancel_draft") return { reply: { saved: false, canceled: true, replayed: true } };
        const current = typeof intent.receipt.ruleId === "string" ? await namedRule(tx, target, intent.receipt.ruleId) : null;
        return { reply: current && current.revision === intent.receipt.revision && current.bindingCreatedAt === bindingCreatedAt
          ? { saved: true, replayed: true, receipt: intent.receipt } : { saved: false, superseded: true } };
      }
      if (!draft || draft.bindingCreatedAt !== bindingCreatedAt) return { reply: draftUnavailable };
      const expected = slackRuleDraftReply(draft.draftId, args.operation === "confirm" ? "save" : "cancel").toLowerCase();
      const chinese = `${args.operation === "confirm" ? "保存" : "取消"} Slack 规则 ${draft.draftId}`.toLowerCase();
      const decision = origin.text.trim().toLowerCase();
      const original = await tx.selectFrom("chat_messages").select("seq").where("id", "=", draft.originMessageId)
        .where("chat_id", "=", target.chatId).executeTakeFirst();
      if (!original || Number(original.seq) >= origin.seq || (decision !== expected && decision !== chinese)
          || await newerOwnerMessage(tx, target, origin)) return { reply: confirmationRequired };
      if (options.now().getTime() >= Date.parse(draft.expiresAt)) return { reply: { saved: false, reason: "draft_expired" } };
      const base = args.operation === "confirm" ? await singleton(tx, target, draft.subscription.source) : null;
      if (args.operation === "confirm") {
        if (base?.ruleId !== draft.baseRuleId || base?.revision !== draft.baseRevision) return { reply: revisionConflict };
        if (base && base.status !== "deleted" && !sameRecipient(base, target, bindingCreatedAt)
            && (draft.operation === "update" || await originalRecipientStillBound(tx, base))) return { reply: occupied };
      }
      return { draft, origin, bindingCreatedAt, base };
    };
    const before = await options.db.transaction().execute(inspect);
    if (!before.draft) return before.reply;
    if (args.operation === "confirm" && (!await currentSource(before.draft.subscription, before.draft.workspaceScope, target, signal)
        || signal.aborted || !await options.registerWorkspaceSource?.(before.draft.subscription, signal))) return sourceUnavailable;
    return options.db.transaction().execute(async tx => {
      const current = await inspect(tx);
      if (!current.draft) return current.reply ?? draftUnavailable;
      const { draft, origin, bindingCreatedAt, base } = current;
      if (signal.aborted || !isDeepStrictEqual(draft, before.draft)) return draftUnavailable;
      const forget = () => sql`DELETE FROM slack_summary_rule_drafts WHERE chat_id=${target.chatId}
        AND owner_id=${target.ownerId} AND draft->>'draftId'=${draft.draftId}`.execute(tx);
      if (args.operation === "cancel_draft") {
        await forget();
        await recordIntent(tx, target, origin, args, { workspace: true, canceled: true });
        return { saved: false, canceled: true };
      }
      const at = options.now().toISOString();
      const rule: SlackWorkspaceSummaryRule = {
        ...target, ...draft.subscription, bindingCreatedAt,
        ruleId: base?.ruleId ?? "swrule_" + randomUUID().replaceAll("-", ""), revision: (base?.revision ?? 0) + 1,
        selection: draft.workspaceScope, definition: draft.definition, status: draft.stateAfterSave, enabledAfter: at,
      };
      if (!await writeRule(tx, rule, base)) return occupied;
      const receipt = await appendReceipt(tx, rule, draft.operation, at);
      await forget();
      await recordIntent(tx, target, origin, args, receipt);
      return { saved: true, receipt };
    });
  }

  return {
    async preview(binding: BotRuntimeBinding, target: SlackRuleTarget, args: Preview, signal: AbortSignal) {
      const names = args.selection.kind === "all_eligible" ? args.selection.exclude : args.selection.channels;
      const instructionWords = new Set(args.ownerInstruction.toLowerCase().match(/[\p{L}\p{N}_-]+/gu));
      if (names.some(name => !instructionWords.has(name.toLowerCase())) || args.teamId && !instructionWords.has(args.teamId.toLowerCase()))
        return scopeUnavailable;
      const before = await options.db.transaction().execute(tx => authorize(tx, binding, target, args.ownerInstruction));
      if (!before || signal.aborted) return scopeUnavailable;
      const verified = await lookup({ ...(args.teamId ? { teamId: args.teamId } : {}), ...(names.length ? { channelNames: names } : {}) }, target, signal);
      if (!verified) return scopeUnavailable;
      const scope: WorkspaceScope = args.selection.kind === "all_eligible"
        ? { kind: "all_eligible", exclude: verified.channels } : { kind: "selected", channels: verified.channels };
      return options.db.transaction().execute(async tx => {
        const current = await authorize(tx, binding, target, args.ownerInstruction);
        if (!current || current.bindingCreatedAt !== before.bindingCreatedAt || signal.aborted) return scopeUnavailable;
        if (!args.definition || !options.registerWorkspaceSource) return { saved: false, activationAvailable: false, scope, destination };
        if (await newerOwnerMessage(tx, target, current.origin)) return { saved: false, superseded: true };
        const intent = await readIntent(tx, target, current.origin);
        const at = options.now();
        if (intent) {
          if (intent.args_digest !== digest(args)) return { saved: false, reason: "owner_instruction_already_used" };
          const latest = await readDraft(tx, target);
          return latest?.originMessageId === current.origin.id && Date.parse(latest.expiresAt) > at.getTime()
            ? { saved: false, replayed: true, draft: describeDraft(latest) } : { saved: false, superseded: true };
        }
        const base = await singleton(tx, target, verified.subscription.source);
        const liveBase = base && base.status !== "deleted" ? base : null;
        const sameBinding = liveBase && sameRecipient(liveBase, target, current.bindingCreatedAt);
        if (liveBase && !sameBinding && (args.ruleId || await originalRecipientStillBound(tx, liveBase))) return occupied;
        if (args.ruleId ? !sameBinding || liveBase.ruleId !== args.ruleId || liveBase.revision !== args.baseRevision : sameBinding)
          return revisionConflict;
        const draft: WorkspaceDraft = {
          draftId: randomUUID().replaceAll("-", "").slice(0, 12), operation: args.ruleId ? "update" : "create",
          source: verified.subscription.source.teamId, subscription: verified.subscription, workspaceScope: scope,
          definition: args.definition, destination, expiresAt: new Date(at.getTime() + SLACK_RULE_DRAFT_TTL_MINUTES * 60_000).toISOString(),
          stateAfterSave: args.ruleId && liveBase?.status === "paused" ? "paused" : "active", bindingCreatedAt: current.bindingCreatedAt,
          ...(base ? { baseRuleId: base.ruleId, baseRevision: base.revision } : {}),
        };
        await sql`INSERT INTO slack_summary_rule_drafts(chat_id, owner_id, bot_id, runtime_id, origin_message_id, draft)
          VALUES (${target.chatId}, ${target.ownerId}, ${target.botId}, ${target.runtimeId}, ${current.origin.id}, ${JSON.stringify(draft)}::jsonb)
          ON CONFLICT (chat_id) DO UPDATE SET owner_id=EXCLUDED.owner_id, bot_id=EXCLUDED.bot_id, runtime_id=EXCLUDED.runtime_id,
            origin_message_id=EXCLUDED.origin_message_id, draft=EXCLUDED.draft`.execute(tx);
        await appendSlackRuleChatNotice(tx, target, SLACK_RULE_DRAFT_HEADER + JSON.stringify(draftPreview(draft)), at.toISOString());
        await recordIntent(tx, target, current.origin, args, { workspace: true, draftId: draft.draftId });
        return { saved: false, draft: describeDraft(draft) };
      });
    },
    decide,
    async get(binding: BotRuntimeBinding, target: SlackRuleTarget, ruleId: string) {
      return options.db.transaction().execute(async tx => {
        const epoch = await recipientEpoch(tx, target);
        const rule = epoch && await options.ownerMessage(tx, binding) ? await namedRule(tx, target, ruleId) : null;
        return rule && rule.bindingCreatedAt === epoch ? { rule: publicRule(rule) } : { found: false };
      });
    },
    async control(binding: BotRuntimeBinding, target: SlackRuleTarget, args: Control, signal: AbortSignal) {
      if (!permitsSlackRuleInstruction(args.ownerInstruction, args.operation)) return confirmationRequired;
      const inspect = async (tx: Tx) => {
        const auth = await authorize(tx, binding, target, args.ownerInstruction);
        if (!auth) return { reply: confirmationRequired };
        const rule = await namedRule(tx, target, args.ruleId);
        if (!rule || rule.bindingCreatedAt !== auth.bindingCreatedAt) return { reply: { saved: false, reason: "rule_unavailable" } };
        const intent = await readIntent(tx, target, auth.origin);
        if (intent) return { reply: intent.args_digest !== digest(args) ? { saved: false, reason: "owner_instruction_already_used" }
          : intent.receipt.revision === rule.revision ? { saved: true, replayed: true, receipt: intent.receipt } : { saved: false, superseded: true } };
        if (rule.revision !== args.baseRevision || rule.status === "deleted" || await newerOwnerMessage(tx, target, auth.origin))
          return { reply: revisionConflict };
        return { rule, origin: auth.origin };
      };
      if (args.operation === "resume") {
        const before = await options.db.transaction().execute(inspect);
        if (!before.rule) return before.reply;
        if (before.rule.status !== "paused" || !await currentSource(before.rule, before.rule.selection, target, signal)) return sourceUnavailable;
      }
      return options.db.transaction().execute(async tx => {
        const current = await inspect(tx);
        if (!current.rule) return current.reply;
        if (signal.aborted) return sourceUnavailable;
        const at = options.now().toISOString();
        const status = args.operation === "pause" ? "paused" : args.operation === "delete" ? "deleted" : "active";
        const rule: SlackWorkspaceSummaryRule = { ...current.rule, revision: current.rule.revision + 1, status, enabledAfter: at };
        if (!await writeRule(tx, rule, current.rule)) return revisionConflict;
        const receipt = await appendReceipt(tx, rule, args.operation, at);
        await recordIntent(tx, target, current.origin, args, receipt);
        return { saved: true, receipt };
      });
    },
  };
}
