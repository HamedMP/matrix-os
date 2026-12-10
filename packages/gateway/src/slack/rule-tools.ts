import { createBotCheckpointsRepository } from "../bots/repositories/checkpoints.js";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "kysely";
import {
    SLACK_RULE_DRAFT_HEADER, SLACK_RULE_DRAFT_TTL_MINUTES, SlackRuleDraftPreviewSchema, SlackRuleOperationSchema, slackRuleDraftReply,
    type BotToolResult, type SlackRuleOperation,
} from "@matrix-os/contracts";
import type { SlackWorkspaceSourceRequest, SlackWorkspaceSourceResponse, SlackWorkspaceSubscriptionRequest } from "@matrix-os/contracts/slack-bridge";
import type { Kysely, Transaction } from "kysely";
import type { OwnerBotDatabase } from "../bots/database.js";
import type { BotRuntimeBinding } from "../bots/runtime-registry.js";
import { BotBrokerActionError } from "../bots/broker-actions.js";
import { createSlackRulesRepository, lockSlackRuleChat, type SlackRule, type SlackRuleTarget } from "./rules.js";
import { permitsSlackRuleInstruction } from "./rule-instruction.js";
import { appendSlackRuleChatNotice, appendSlackRuleReceipt } from "./rule-receipt.js";
import { BotStateError } from "../bots/repositories/shared.js";
import type { PrivateSlackThreadContext } from "./private-thread-context.js";
import { enrolledSlackSourceId } from "./enrolled-read-source.js";
import { z } from "zod/v4";
import { createWorkspaceRuleOperations, listWorkspaceRules } from "./workspace-rules.js";
import { discoverScopedSlackRuleSource, scopedSlackRuleGrantCurrent, supportsScopedSlackRule, type ScopedSlackRuleChannels } from "./agent-routes.js";

const result = (value: unknown): BotToolResult => ({ ok: true, content: [{ type: "text", text: JSON.stringify(value) }] });
const clarification = (operation: SlackRuleOperation["operation"]) => result({
    saved: false,
    clarification: operation === "create" || operation === "update"
        ? "Ask one short question about any missing or conflicting choice: the approved channel, all messages or mentions only, when to send the summary, or the language. When those are clear, ask the owner to send the full instruction in one message. The default focus is key points."
        : "Ask the owner to state the requested change directly in this private chat, for example: Pause my Slack summary rule.",
});
const freshOwnerTurn = () => result({
    saved: false,
    reason: "fresh_owner_turn_required",
    clarification: "Send the complete Slack rule instruction or decision in a new turn in this private Matrix Chat. You can queue it to run after the current reply finishes.",
});
function replayRule(rules: SlackRule[], receipt: Record<string, unknown>) {
    const live = rules.find(rule => rule.ruleId === receipt.ruleId);
    return live?.revision === receipt.revision
        ? result({ saved: true, replayed: true, receipt })
        : result({ saved: false, superseded: true, current: live });
}

export function createSlackRuleTools(options: {
    db: Kysely<OwnerBotDatabase>;
    ownerId: string;
    runtimeId: string;
    context: Pick<PrivateSlackThreadContext, "enrollment">;
    now?: () => Date;
    afterCommit?(chatId: string): Promise<void>;
    workspaceSource?(input: SlackWorkspaceSourceRequest, signal: AbortSignal): Promise<SlackWorkspaceSourceResponse>;
    registerWorkspaceSource?(input: SlackWorkspaceSubscriptionRequest, signal: AbortSignal): Promise<boolean>;
    listScopedChannels?: ScopedSlackRuleChannels;
}) {
    const repository = createSlackRulesRepository(options.db);
    const now = options.now ?? (() => new Date());
    async function hasInRunReply(tx: Kysely<OwnerBotDatabase>, binding: BotRuntimeBinding) {
        // Steering does not persist authenticated owner HTTP provenance. It can
        // supersede this run's decision, but cannot authorize a rule change.
        return Boolean(await tx.selectFrom("chat_run_steers").select("id")
            .where("chat_id", "=", binding.chatId).where("run_id", "=", binding.runId)
            .where("status", "in", ["pending", "accepted"]).executeTakeFirst());
    }
    async function ownerMessage(tx: Kysely<OwnerBotDatabase>, binding: BotRuntimeBinding) {
        const row = await tx.selectFrom("chat_runs as run").innerJoin("chat_turns as turn", "turn.id", "run.turn_id").innerJoin("chat_messages as message", "message.id", "turn.input_message_id")
            .select(["message.id", "message.seq", "message.parts", "turn.owner_http_input", "turn.client_request_id", "run.driver_kind", "run.instance_id"])
            .where("run.id", "=", binding.runId).where("run.chat_id", "=", binding.chatId).where("turn.chat_id", "=", binding.chatId).where("message.chat_id", "=", binding.chatId)
            .where("message.actor_id", "=", binding.ownerId).where("message.role", "=", "user").where("message.state", "=", "committed").executeTakeFirst();
        if (!row?.owner_http_input || row.driver_kind !== "matrix_bot" || row.instance_id !== "matrix_bot_default" || row.client_request_id.startsWith("req_answer_"))
            return undefined;
        const parts = typeof row.parts === "string" ? JSON.parse(row.parts) : row.parts;
        if (!Array.isArray(parts) || !parts.length || parts.some(part => part.type !== "text"))
            return undefined;
        return { id: row.id, seq: Number(row.seq), text: parts.map(part => part.text).join("\n") };
    }
    async function consumedImportedContent(tx: Transaction<OwnerBotDatabase>, binding: BotRuntimeBinding) {
        const imported = await createBotCheckpointsRepository(tx).listForRun({ ownerId: binding.ownerId, runId: binding.runId }, tx);
        return imported.some(item => ["integration.call", "artifact.read", "jev.inbox", "mcp.call", "browser.action", "agent.task"].includes(String(item.action.capability)));
    }
    const workspace = createWorkspaceRuleOperations({ ...options, now, ownerMessage, hasInRunReply, consumedImportedContent });
    async function notifyCommit(chatId: string) {
        try {
            await options.afterCommit?.(chatId);
        } catch (error) {
            console.warn("[slack-rules] committed authority cleanup unavailable", error instanceof Error ? error.name : "UnknownError");
        }
    }
    return {
        async execute(binding: BotRuntimeBinding, raw: SlackRuleOperation, signal: AbortSignal): Promise<BotToolResult> {
            const args = SlackRuleOperationSchema.parse(raw);
            if (signal.aborted || binding.ownerId !== options.ownerId || binding.group || binding.readonlySummary || binding.requestClass !== "interactive")
                throw new BotBrokerActionError("not_granted");
            const changesRule = args.operation !== "list" && args.operation !== "get";
            if (changesRule && await hasInRunReply(options.db, binding))
                return freshOwnerTurn();
            const target: SlackRuleTarget = { ownerId: binding.ownerId, botId: binding.botId, chatId: binding.chatId, runtimeId: options.runtimeId };
            if (args.operation === "preview_workspace_scope") {
                try {
                    return result(await workspace.preview(binding, target, args, signal));
                } catch (error: unknown) {
                    if (error instanceof BotStateError)
                        return result({ saved: false, activationAvailable: false, reason: "workspace_scope_unavailable" });
                    throw error;
                }
            }
            // Verify a real owner's exact Save before performing the live enrollment lookup.
            if (args.operation === "confirm") {
                const origin = await ownerMessage(options.db, binding);
                if (!origin) throw new BotBrokerActionError("denied");
                if (origin.text !== args.ownerInstruction || !matchesSlackRuleDraftDecision(origin.text, args.draftId, args.operation))
                    return result({ saved: false, reason: "explicit_confirmation_required" });
            }
            if (options.registerWorkspaceSource) {
                try {
                    const reply = args.operation === "confirm" || args.operation === "cancel_draft"
                        ? await workspace.decide(binding, target, args, signal)
                        : "ruleId" in args && args.ruleId?.startsWith("swrule_")
                            ? args.operation === "get" ? await workspace.get(binding, target, args.ruleId)
                                : args.operation === "pause" || args.operation === "resume" || args.operation === "delete"
                                    ? await workspace.control(binding, target, args, signal) : undefined
                            : undefined;
                    if (reply) {
                        if ("saved" in reply && reply.saved && !("replayed" in reply)) await notifyCommit(target.chatId);
                        return result(reply);
                    }
                } catch (error) {
                    if (error instanceof BotStateError) return result({ saved: false, reason: error.code });
                    throw error;
                }
            }
            const checkedDraft = options.listScopedChannels && args.operation === "confirm"
                ? await readSlackRuleDraft(options.db, target) : undefined;
            const scopedConfirm = checkedDraft?.scoped === true;
            let scoped: Awaited<ReturnType<typeof discoverScopedSlackRuleSource>>;
            if (options.listScopedChannels && (args.operation === "list" || args.operation === "preview" || args.operation === "resume" || scopedConfirm)) {
                try {
                    scoped = await discoverScopedSlackRuleSource(options.db, target, options.listScopedChannels, signal);
                } catch (error: unknown) {
                    if (!signal.aborted) console.warn("[slack-rules] scoped source discovery unavailable", error instanceof Error ? error.name : "UnknownError");
                }
            }
            const scopedPreview = args.operation === "preview" && args.sourceId === scoped?.source.sourceId;
            const needsEnrollment = ["create", "update", "resume", "preview"].includes(args.operation);
            let enrolled = (needsEnrollment && !scopedPreview) || (args.operation === "confirm" && !scopedConfirm)
                ? await options.context.enrollment({ ...target, signal }) : undefined;
            if (args.operation === "list") {
                try {
                    enrolled = await options.context.enrollment({ ...target, signal });
                } catch (error: unknown) {
                    if (!signal.aborted) console.warn("[slack-rules] source discovery unavailable", error instanceof Error ? error.name : "UnknownError");
                }
            }
            if (needsEnrollment && !enrolled && !scopedPreview && !(args.operation === "resume" && scoped))
                throw new BotBrokerActionError("not_granted");
            const sourceId = enrolled ? enrolledSlackSourceId(enrolled) : undefined;
            const enrolledLabel = enrolled?.channel.name ? `#${enrolled.channel.name}` : enrolled?.channel.id;
            if ((args.operation === "create" || args.operation === "preview" && !scopedPreview) && args.sourceId !== sourceId)
                throw new BotBrokerActionError("not_granted");
            const enrolledDraftSource: SlackRuleDraftSource | undefined = enrolled && "scope" in enrolled && enrolled.scope === "channel"
                && sourceId && enrolledLabel && !signal.aborted ? {
                    sourceId, grantId: enrolled.access.grantId, appId: enrolled.appId,
                    teamId: enrolled.teamId, channelId: enrolled.channel.id, source: enrolledLabel,
                } : undefined;
            const draftSource = scopedPreview || scopedConfirm ? scoped?.source : enrolledDraftSource;
            if (args.operation === "preview" && !draftSource)
                throw new BotBrokerActionError("not_granted");
            let committed=false;
            try {
                const answer = await options.db.transaction().execute(async (tx) => {
                    await lockSlackRuleChat(tx, target);
                    if (changesRule && await hasInRunReply(tx, binding))
                        return freshOwnerTurn();
                    const origin = await ownerMessage(tx, binding);
                    if (!origin)
                        throw new BotBrokerActionError("denied");
                    const rules = await repository.list(target, tx);
                    const scopedSource = scoped && !signal.aborted && await scopedSlackRuleGrantCurrent(tx, scoped.route)
                        ? scoped.source : undefined;
                    if (args.operation === "list")
                        return result({
                            rules, ...(options.registerWorkspaceSource ? { workspaceRules: await listWorkspaceRules(tx, target) } : {}),
                            ...(sourceId && enrolledLabel && !signal.aborted ? { enrolledSource: { sourceId, label: enrolledLabel } } : {}),
                            ...(scopedSource ? { scopedSource: { sourceId: scopedSource.sourceId, label: scopedSource.source } } : {}),
                        });
                    const existing = "ruleId" in args ? rules.find(rule => rule.ruleId === args.ruleId) : undefined;
                    if (args.operation === "get")
                        return existing ? result({ rule: existing }) : result({ found: false });
                    if (args.ownerInstruction !== origin.text)
                        return clarification(args.operation);
                    if (await consumedImportedContent(tx, binding))
                        return result({ saved: false, clarification: "This run already consumed imported content. Repeat the complete standing rule instruction in a fresh message in this private Matrix Chat. No rule was changed." });
                    const argsDigest = createHash("sha256").update(JSON.stringify(args)).digest("hex");
                    const prior = (await sql<{ args_digest: string; receipt: Record<string, unknown> }>`
                        SELECT args_digest, receipt FROM slack_summary_rule_intents
                        WHERE owner_id = ${target.ownerId} AND message_id = ${origin.id}
                    `.execute(tx)).rows[0];
                    const recordIntent = (receipt: unknown) => sql`
                        INSERT INTO slack_summary_rule_intents(owner_id, message_id, args_digest, receipt)
                        VALUES(${target.ownerId}, ${origin.id}, ${argsDigest}, ${JSON.stringify(receipt)}::jsonb)
                    `.execute(tx);
                    if (prior && prior.args_digest !== argsDigest)
                        return result({ saved: false, reason: "owner_instruction_already_used" });
                    const currentTime = now();
                    if (args.operation === "preview" || args.operation === "confirm" || args.operation === "cancel_draft") {
                        const pending = await readSlackRuleDraft(tx, target);
                        if (args.operation === "preview") {
                            if (signal.aborted) throw new BotBrokerActionError("timeout");
                            if (prior)
                                return pending?.originMessageId === origin.id && currentTime.getTime() < Date.parse(pending.expiresAt)
                                    ? result({ saved: false, replayed: true, draft: describeSlackRuleDraft(pending) })
                                    : result({ saved: false, superseded: true });
                            const newerInput = await tx.selectFrom("chat_messages").select("id")
                                .where("chat_id", "=", target.chatId).where("seq", ">", origin.seq)
                                .where("actor_id", "=", target.ownerId).where("role", "=", "user")
                                .where("state", "=", "committed").limit(1).executeTakeFirst();
                            if (newerInput)
                                return result({ saved: false, superseded: true });
                            const source = draftSource!;
                            if (source.scoped && !scopedSource)
                                return result({ saved: false, reason: "source_unavailable" });
                            if (source.scoped && !supportsScopedSlackRule(args.definition))
                                return result({ saved: false, reason: "unsupported_scoped_rule", clarification: "This channel grant supports immediate summaries of each approved new message." });
                            const base = rules.find(rule => rule.grantId === source.grantId);
                            if (args.ruleId
                                ? base?.ruleId !== args.ruleId || base.revision !== args.baseRevision || base.status === "deleted"
                                : base && base.status !== "deleted")
                                return result({ saved: false, reason: "revision_conflict" });
                            const draft = await stageSlackRuleDraft(tx, target, { ...source,
                                operation: args.ruleId ? "update" : "create",
                                definition: args.definition, base, originMessageId: origin.id, now: currentTime });
                            await recordIntent({ draftId: draft.draftId });
                            return result({ saved: false, draft });
                        }
                        if (!matchesSlackRuleDraftDecision(origin.text, args.draftId, args.operation))
                            return result({ saved: false, reason: "explicit_confirmation_required" });
                        if (args.operation === "cancel_draft" && prior)
                            return result({ saved: false, canceled: true, replayed: true });
                        if (args.operation === "confirm" && prior)
                            return replayRule(rules, prior.receipt);
                        if (!pending || pending.draftId !== args.draftId || pending.originMessageId === origin.id)
                            return result({ saved: false, reason: "draft_unavailable" });
                        const previous = await tx.selectFrom("chat_messages").select("seq")
                            .where("id", "=", pending.originMessageId).executeTakeFirstOrThrow();
                        if (origin.seq <= Number(previous.seq))
                            return result({ saved: false, reason: "explicit_confirmation_required" });
                        if (currentTime.getTime() >= Date.parse(pending.expiresAt))
                            return result({ saved: false, reason: "draft_expired" });
                        if (signal.aborted) throw new BotBrokerActionError("timeout");
                        if (args.operation === "cancel_draft") {
                            await removeSlackRuleDraft(tx, target, pending.draftId);
                            await recordIntent({ canceled: true });
                            return result({ saved: false, canceled: true });
                        }
                        const source = pending.scoped ? scopedSource : enrolledDraftSource;
                        if (!source || source.scoped !== pending.scoped
                            || Object.entries(source).some(([key, value]) => pending[key as keyof SlackRuleDraftSource] !== value))
                            return result({ saved: false, reason: "source_unavailable" });
                        if (pending.scoped && (!supportsScopedSlackRule(pending.definition)
                            || await hasNewerOwnerRuleTurn(tx, target, origin.seq)))
                            return result({ saved: false, superseded: true });
                        const base = rules.find(rule => rule.grantId === pending.grantId);
                        if (base?.ruleId !== pending.baseRuleId || base?.revision !== pending.baseRevision)
                            return result({ saved: false, reason: "revision_conflict" });
                        const provenance = { originMessageId: origin.id, now: currentTime.toISOString() };
                        const rule = pending.operation === "update" && base
                            ? await repository.change(target, { ...provenance, ruleId: base.ruleId, baseRevision: base.revision,
                                operation: "update", definition: pending.definition }, tx)
                            : await repository.save({ ...target, ...provenance, sourceId: pending.sourceId, grantId: pending.grantId,
                                channelId: pending.channelId, label: pending.source, definition: pending.definition }, tx);
                        const receipt = await appendSlackRuleReceipt(tx, rule, pending.operation, provenance.now);
                        await removeSlackRuleDraft(tx, target, pending.draftId);
                        await recordIntent(receipt);
                        committed = true;
                        return result({ saved: true, receipt });
                    }
                    const label = enrolledLabel ?? existing?.label;
                    const definition = args.operation === "create" || args.operation === "update" ? args.definition : undefined;
                    if (!permitsSlackRuleInstruction(origin.text, args.operation, definition, definition ? label : undefined))
                        return clarification(args.operation);
                    const canResumeScoped = args.operation === "resume" && scopedSource && existing?.grantId === scopedSource.grantId
                        && existing.sourceId === scopedSource.sourceId && supportsScopedSlackRule(existing.definition);
                    if (needsEnrollment && existing && !canResumeScoped
                        && (existing.grantId !== enrolled?.access.grantId || existing.sourceId !== sourceId))
                        throw new BotBrokerActionError("not_granted");
                    if (prior)
                        return replayRule(rules, prior.receipt);
                    const at = currentTime.toISOString();
                    const rule = args.operation === "create" ? await repository.save({ ...target, sourceId: sourceId!, grantId: enrolled!.access.grantId, channelId: enrolled!.channel.id, label: label!, definition: args.definition, originMessageId: origin.id, now: at }, tx) : await repository.change(target, { ...args, originMessageId: origin.id, now: at }, tx);
                    const receipt = await appendSlackRuleReceipt(tx, rule, args.operation, at);
                    await recordIntent(receipt);
                    committed=true;
                    return result({ saved: true, receipt });
                });
                if (committed) await notifyCommit(binding.chatId);
                return answer;
            }
            catch (error) {
                if (error instanceof BotStateError)
                    return result({ saved: false, reason: error.code });
                throw error;
            }
        },
    };
}
export type SlackRuleTools = ReturnType<typeof createSlackRuleTools>;

const DraftSchema = SlackRuleDraftPreviewSchema.omit({ destination: true }).extend({
    sourceId: z.string().regex(/^slack_enrolled_[a-f0-9]{32}$/),
    grantId: z.string().regex(/^[a-f0-9]{64}$/),
    appId: z.string().min(1).max(80),
    teamId: z.string().min(1).max(80),
    channelId: z.string().min(1).max(80),
    scoped: z.literal(true).optional(),
    baseRevision: z.number().int().positive().optional(),
    baseRuleId: z.string().regex(/^srule_[a-f0-9]{32}$/).optional(),
});
type SlackRuleDraft = z.infer<typeof DraftSchema>;
type SlackRuleDraftSource = Pick<SlackRuleDraft, "sourceId" | "grantId" | "appId" | "teamId" | "channelId" | "source" | "scoped">;
type Tx = Transaction<OwnerBotDatabase>;

const destination = "This private Matrix Chat" as const;

function matchesSlackRuleDraftDecision(text: string, draftId: string, operation: "confirm" | "cancel_draft") {
    const chinese = operation === "confirm" ? `保存 Slack 规则 ${draftId}` : `取消 Slack 规则 ${draftId}`;
    const english = slackRuleDraftReply(draftId, operation === "confirm" ? "save" : "cancel");
    const decision = text.trim().toLowerCase();
    return decision === english.toLowerCase() || decision === chinese.toLowerCase();
}

function draftPreview(draft: SlackRuleDraft) {
    const { draftId, operation, source, definition, stateAfterSave, expiresAt } = draft;
    return { draftId, operation, source, definition, stateAfterSave, expiresAt, destination };
}

function describeSlackRuleDraft(draft: SlackRuleDraft) {
    return { ...draftPreview(draft), saveCommand: slackRuleDraftReply(draft.draftId, "save"),
        cancelCommand: slackRuleDraftReply(draft.draftId, "cancel") };
}

async function hasNewerOwnerRuleTurn(tx: Tx, target: SlackRuleTarget, seq: number) {
    return Boolean(await tx.selectFrom("chat_messages as message")
        .innerJoin("chat_turns as turn", "turn.input_message_id", "message.id")
        .select("message.id").where("message.chat_id", "=", target.chatId).where("turn.chat_id", "=", target.chatId)
        .where("message.actor_id", "=", target.ownerId).where("message.role", "=", "user").where("message.state", "=", "committed")
        .where("turn.owner_http_input", "=", true).where("message.seq", ">", seq).limit(1).executeTakeFirst());
}

async function readSlackRuleDraft(tx: Kysely<OwnerBotDatabase>, target: SlackRuleTarget) {
    const { rows } = await sql<{ draft: unknown; origin_message_id: string }>`
        SELECT draft, origin_message_id FROM slack_summary_rule_drafts
        WHERE chat_id = ${target.chatId} AND owner_id = ${target.ownerId}
          AND bot_id = ${target.botId} AND runtime_id = ${target.runtimeId} AND NOT (draft ? 'workspaceScope')
    `.execute(tx);
    const row = rows[0];
    return row ? { ...DraftSchema.parse(row.draft), originMessageId: row.origin_message_id } : undefined;
}

async function stageSlackRuleDraft(tx: Tx, target: SlackRuleTarget, input: SlackRuleDraftSource & {
    operation: SlackRuleDraft["operation"];
    definition: SlackRuleDraft["definition"];
    base?: SlackRule;
    originMessageId: string;
    now: Date;
}) {
    const { base, now, originMessageId, ...fields } = input;
    const draft = DraftSchema.parse({
        ...fields,
        draftId: randomUUID().replaceAll("-", "").slice(0, 12),
        ...(base ? { baseRevision: base.revision, baseRuleId: base.ruleId } : {}),
        stateAfterSave: base?.status === "paused" ? "paused" : "active",
        expiresAt: new Date(now.getTime() + SLACK_RULE_DRAFT_TTL_MINUTES * 60_000).toISOString(),
    });
    await sql`
        INSERT INTO slack_summary_rule_drafts(chat_id, owner_id, bot_id, runtime_id, origin_message_id, draft)
        VALUES (${target.chatId}, ${target.ownerId}, ${target.botId}, ${target.runtimeId}, ${originMessageId}, ${JSON.stringify(draft)}::jsonb)
        ON CONFLICT (chat_id) DO UPDATE SET owner_id = EXCLUDED.owner_id, bot_id = EXCLUDED.bot_id,
          runtime_id = EXCLUDED.runtime_id, origin_message_id = EXCLUDED.origin_message_id, draft = EXCLUDED.draft
    `.execute(tx);
    await appendSlackRuleChatNotice(tx, target, SLACK_RULE_DRAFT_HEADER + JSON.stringify(draftPreview(draft)), now.toISOString());
    return describeSlackRuleDraft(draft);
}

async function removeSlackRuleDraft(tx: Tx, target: SlackRuleTarget, draftId: string) {
    await sql`
        DELETE FROM slack_summary_rule_drafts WHERE chat_id = ${target.chatId}
          AND owner_id = ${target.ownerId} AND bot_id = ${target.botId} AND runtime_id = ${target.runtimeId}
          AND draft->>'draftId' = ${draftId}
    `.execute(tx);
}
