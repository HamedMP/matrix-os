import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ChatAgentIdSchema } from "@matrix-os/contracts";
import {
  SlackThreadContextEnrollmentResponseSchema,
  type SlackThreadContextEnrollmentResponse, type SlackThreadContextEnvelope,
} from "@matrix-os/contracts/slack-bridge";
import { sql, type Kysely, type QueryExecutorProvider } from "kysely";
import type { OwnerBotDatabase } from "../bots/database.js";
import { BotResourceGrantError } from "../bots/resource-grant-service.js";
import { BotResourceScopeSchema, isGithubDeveloperReviewConnection } from "../bots/resource-grant-scope.js";
import { createBotResourceGrantsRepository, findPrivateResourceBinding } from "../bots/repositories/resource-grants.js";
import { toSafeInteger, type BotExecutor } from "../bots/repositories/shared.js";
import { lockChatAgentOwner } from "../chat/agent-owner-lock.js";
import type { ChatDatabase } from "../chat/database.js";
import { privateBotSourceChat } from "../chat/private-routine-authority.js";
import { slackReviewPolicyIdentity } from "./pilot-review-policy-authority.js";

export const SLACK_PILOT_REVIEW_GRANT_PREFIX = "rgr_7ec000000000";
const DISCOVERY_TIMEOUT_MS = 7_500;
type PilotSource = {
  appId: string; teamId: string; channelId: string; pilotBotId: string; pilotChatId: string; pilotGrantId: string;
};
type ReviewRepository = { repositoryId: string; fullName: string };
type ReviewTarget = {
  ownerId: string; agentId: string; chatId: string; bindingCreatedAt: string;
  github: ReviewRepository & { grantId: string; revision: number; connectionId: string };
};
export type SlackPilotReviewRule = PilotSource & ReviewTarget & {
  runtimeId: string; routeId: string; revision: number; enabled: boolean; enabledAfter: string;
  policyIdentity?: string;
  /** Enriched from owner settings during resolution; the watch document stores only its identity. */
  reviewPolicy?: string | null;
};
type RuleView = { rule?: SlackPilotReviewRule; eligible: boolean; authority?: string };
type SetPilotRule = { ownerId: string; agentId: string; enabled: boolean; baseRevision: number; expectedAuthority?: string };

async function bootstrap(db: Kysely<OwnerBotDatabase>) {
  await db.transaction().execute(async tx => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('matrix-slack-pilot-review-rules'))`.execute(tx);
    // Isolated Dev owns this add-on. Older runtimes can keep managing the existing summary and grants.
    await sql`CREATE TABLE IF NOT EXISTS slack_pilot_review_rules (
      owner_id TEXT NOT NULL, runtime_id TEXT NOT NULL, agent_id TEXT NOT NULL, chat_id TEXT NOT NULL,
      route_id TEXT NOT NULL UNIQUE CHECK (route_id ~ '^rgr_7ec000000000[a-f0-9]{20}$'),
      revision BIGINT NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991), enabled BOOLEAN NOT NULL,
      document JSONB NOT NULL CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 4096),
      PRIMARY KEY (owner_id, runtime_id, agent_id),
      FOREIGN KEY (owner_id, agent_id, chat_id) REFERENCES bot_chat_bindings(owner_id, bot_id, chat_id) ON DELETE CASCADE
    )`.execute(tx);
    await sql`ALTER TABLE slack_pilot_review_rules ADD COLUMN IF NOT EXISTS contextual_enabled BOOLEAN NOT NULL DEFAULT FALSE`.execute(tx);
    // Earlier Gateways select enabled rows and cannot interpret a saved contextual policy.
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS slack_pilot_review_effective_owner_runtime
      ON slack_pilot_review_rules (owner_id, runtime_id) WHERE enabled OR contextual_enabled`.execute(tx);
  });
}

async function readRule(db: QueryExecutorProvider, ownerId: string, runtimeId: string, agentId?: string, lock = false) {
  const row = (await sql<{ document: SlackPilotReviewRule }>`
    SELECT document FROM slack_pilot_review_rules
    WHERE owner_id=${ownerId} AND runtime_id=${runtimeId} AND ${agentId === undefined ? sql`(enabled OR contextual_enabled)` : sql`agent_id=${agentId}`}
    ${lock ? sql`FOR SHARE` : sql``}`.execute(db)).rows[0];
  return row?.document;
}

async function reviewerTarget(db: BotExecutor, ownerId: string, agentId: string): Promise<ReviewTarget | undefined> {
  const binding = await findPrivateResourceBinding(db, ownerId, agentId);
  if (!binding || !await privateBotSourceChat(db as unknown as Kysely<ChatDatabase>, { type: "personal", ownerId }, binding.chatId, agentId)) return;
  const row = await createBotResourceGrantsRepository(db, binding).findActive("github_repository");
  if (!row || !isGithubDeveloperReviewConnection(row.connection_id)) return;
  const scope = BotResourceScopeSchema.safeParse(row.scope);
  if (!scope.success || scope.data.kind !== "github_repository") return;
  return { ...binding, github: { repositoryId: scope.data.repositoryId, fullName: scope.data.fullName,
    grantId: row.grant_id, revision: toSafeInteger(row.revision), connectionId: row.connection_id } };
}

async function pilotPrivate(db: BotExecutor, ownerId: string, source: PilotSource) {
  // Publication already owns the reviewer's Chat lock. Lookup the pilot with no additional Chat locks.
  if (!await privateBotSourceChat(db as unknown as Kysely<ChatDatabase>, { type: "personal", ownerId },
    source.pilotChatId, source.pilotBotId)) return false;
  return Boolean(await db.selectFrom("bot_chat_bindings").select("bot_id").where("owner_id", "=", ownerId)
    .where("chat_id", "=", source.pilotChatId).where("bot_id", "=", source.pilotBotId)
    .where("kind", "=", "direct").where("removed_at", "is", null).executeTakeFirst());
}

/** Final check shares the caller's Chat publication transaction and pins the precise saved grant. */
export async function pilotReviewPublicationCurrent(executor: QueryExecutorProvider, rule: SlackPilotReviewRule) {
  if (!rule.enabled) return false;
  const db = executor as BotExecutor;
  const target = await reviewerTarget(db, rule.ownerId, rule.agentId);
  if (!target || target.chatId !== rule.chatId || target.bindingCreatedAt !== rule.bindingCreatedAt
    || !isDeepStrictEqual(target.github, rule.github) || !await pilotPrivate(db, rule.ownerId, rule)) return false;
  const stored = { ...rule };
  delete stored.reviewPolicy;
  return isDeepStrictEqual(await readRule(db, rule.ownerId, rule.runtimeId, rule.agentId, true), stored);
}

function sourceMatches(rule: SlackPilotReviewRule, envelope: SlackThreadContextEnvelope) {
  const { event, source } = envelope;
  return Boolean(source && !envelope.summary && Number(event.ts) * 1000 > Date.parse(rule.enabledAfter)
    && source.textDigest === createHash("sha256").update(event.text).digest("hex")
    && rule.ownerId === envelope.ownerId && rule.runtimeId === envelope.runtimeId && rule.pilotGrantId === envelope.grantId
    && rule.pilotBotId === envelope.botId && rule.pilotChatId === envelope.chatId && rule.appId === event.appId
    && rule.teamId === event.teamId && rule.channelId === event.channelId);
}

function ruleAuthority(target: ReviewTarget, source: PilotSource) {
  return createHash("sha256").update(JSON.stringify([
    target.ownerId, target.agentId, target.chatId, target.bindingCreatedAt, target.github.grantId,
    target.github.revision, target.github.connectionId, target.github.repositoryId, target.github.fullName,
    source.appId, source.teamId, source.channelId, source.pilotBotId, source.pilotChatId, source.pilotGrantId,
  ])).digest("hex");
}

export async function createSlackPilotReviewRules(options: {
  db: Kysely<OwnerBotDatabase>; ownerId: string; runtimeId: string;
  repository: ReviewRepository;
  discoverEnrollment(signal: AbortSignal): Promise<SlackThreadContextEnrollmentResponse>;
  isActiveManagedAgent(ownerId: string, agentId: string): Promise<boolean>;
  readReviewPolicy?(agentId: string): Promise<string | null | undefined>;
  now?(): Date;
}) {
  const { db, ownerId, runtimeId, repository } = options;
  const owner = { type: "personal" as const, ownerId };
  const now = options.now ?? (() => new Date());
  await bootstrap(db);

  function assertOwner(caller: string, agentId: string) {
    if (caller !== ownerId) throw new BotResourceGrantError("denied");
    if (!ChatAgentIdSchema.safeParse(agentId).success) throw new BotResourceGrantError("missing");
  }
  async function recipient(tx: BotExecutor, agentId: string) {
    if (!await options.isActiveManagedAgent(ownerId, agentId)) return;
    const target = await reviewerTarget(tx, ownerId, agentId);
    if (target?.github.repositoryId === repository.repositoryId && target.github.fullName === repository.fullName) return target;
  }
  async function eligibleTarget(tx: BotExecutor, agentId: string) {
    const active = await readRule(tx, ownerId, runtimeId);
    if (active && active.agentId !== agentId) return;
    return recipient(tx, agentId);
  }
  async function discover(callerSignal?: AbortSignal): Promise<PilotSource | undefined> {
    const signal = AbortSignal.any([AbortSignal.timeout(DISCOVERY_TIMEOUT_MS), ...(callerSignal ? [callerSignal] : [])]);
    if (signal.aborted) return;
    try {
      const result = SlackThreadContextEnrollmentResponseSchema.safeParse(await options.discoverEnrollment(signal));
      if (!result.success || !result.data.available || signal.aborted) return;
      const enrollment = result.data;
      if (enrollment.scope !== "channel" || enrollment.channel.name !== "tech" || enrollment.access.ownerId !== ownerId
        || enrollment.access.runtimeId !== runtimeId) return;
      return { appId: enrollment.appId, teamId: enrollment.teamId, channelId: enrollment.channelId,
        pilotGrantId: enrollment.access.grantId, pilotBotId: enrollment.access.botId, pilotChatId: enrollment.access.chatId };
    } catch (error: unknown) {
      if (!signal.aborted) console.warn("[slack-pilot-review] enrollment unavailable", error instanceof Error ? error.name : "UnknownError");
      return;
    }
  }
  async function persist(tx: BotExecutor, previous: SlackPilotReviewRule | undefined, rule: SlackPilotReviewRule) {
    const contextualEnabled = rule.enabled && rule.policyIdentity !== undefined;
    const legacyEnabled = rule.enabled && !contextualEnabled;
    const row = previous ? await sql`UPDATE slack_pilot_review_rules SET
      chat_id=${rule.chatId}, revision=${rule.revision}, enabled=${legacyEnabled}, contextual_enabled=${contextualEnabled},
      document=${JSON.stringify(rule)}::jsonb
      WHERE owner_id=${ownerId} AND runtime_id=${runtimeId} AND agent_id=${rule.agentId} AND revision=${previous.revision} RETURNING route_id`.execute(tx)
      : await sql`INSERT INTO slack_pilot_review_rules (owner_id,runtime_id,agent_id,chat_id,route_id,revision,enabled,contextual_enabled,document)
      VALUES (${ownerId},${runtimeId},${rule.agentId},${rule.chatId},${rule.routeId},${rule.revision},${legacyEnabled},${contextualEnabled},${JSON.stringify(rule)}::jsonb)
      ON CONFLICT DO NOTHING RETURNING route_id`.execute(tx);
    if (!row.rows.length) throw new BotResourceGrantError("conflict");
    return rule;
  }
  async function lockedSet(tx: BotExecutor, input: SetPilotRule, source?: PilotSource, signal?: AbortSignal) {
    await lockChatAgentOwner(tx as unknown as Kysely<ChatDatabase>, owner);
    if (signal?.aborted) throw new BotResourceGrantError("denied");
    if (!input.enabled) {
      const previous = await readRule(tx, ownerId, runtimeId, input.agentId);
      if (!previous) throw new BotResourceGrantError("missing");
      if (!previous.enabled && [previous.revision, previous.revision - 1].includes(input.baseRevision)) return previous;
      if (previous.revision !== input.baseRevision) throw new BotResourceGrantError("conflict");
      return persist(tx, previous, { ...previous, enabled: false, revision: previous.revision + 1 });
    }
    const target = await eligibleTarget(tx, input.agentId);
    if (!source || !target || source.pilotBotId === target.agentId || source.pilotChatId === target.chatId
      || !await pilotPrivate(tx, ownerId, source) || signal?.aborted) throw new BotResourceGrantError("denied");
    const expected = ruleAuthority(target, source);
    if (input.expectedAuthority !== expected) throw new BotResourceGrantError("conflict");
    const previous = await readRule(tx, ownerId, runtimeId, input.agentId);
    if (previous?.enabled && ruleAuthority(previous, previous) === expected
      && [previous.revision, previous.revision - 1].includes(input.baseRevision)) return previous;
    if ((previous?.revision ?? 0) !== input.baseRevision) throw new BotResourceGrantError("conflict");
    const policyIdentity = slackReviewPolicyIdentity(await options.readReviewPolicy?.(input.agentId));
    return persist(tx, previous, { ...source, ...target, runtimeId, enabled: true, enabledAfter: now().toISOString(),
      ...(policyIdentity ? { policyIdentity } : {}),
      routeId: previous?.routeId ?? SLACK_PILOT_REVIEW_GRANT_PREFIX + randomBytes(10).toString("hex"),
      revision: input.baseRevision + 1 });
  }

  return {
    async read(caller: string, agentId: string, signal?: AbortSignal): Promise<RuleView> {
      assertOwner(caller, agentId);
      const initial = await db.transaction().execute(async tx => ({
        target: await eligibleTarget(tx, agentId), rule: await readRule(tx, ownerId, runtimeId, agentId),
      }));
      const view = { ...(initial.rule ? { rule: initial.rule } : {}), eligible: false };
      if (!initial.target || signal?.aborted) return view;
      const source = await discover(signal);
      if (!source || signal?.aborted) return view;
      return db.transaction().execute(async tx => {
        const current = await eligibleTarget(tx, agentId);
        const rule = await readRule(tx, ownerId, runtimeId, agentId);
        const latest = { ...(rule ? { rule } : {}), eligible: false };
        if (!current || source.pilotBotId === current.agentId || source.pilotChatId === current.chatId
          || !isDeepStrictEqual(initial.target, current) || !await pilotPrivate(tx, ownerId, source)) return latest;
        return { ...latest, eligible: true, authority: ruleAuthority(current, source) };
      });
    },
    async set(input: SetPilotRule, signal?: AbortSignal) {
      assertOwner(input.ownerId, input.agentId);
      if (!Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0 || signal?.aborted) throw new BotResourceGrantError("denied");
      let source: PilotSource | undefined;
      if (input.enabled) {
        if (!input.expectedAuthority || !await db.transaction().execute(tx => eligibleTarget(tx, input.agentId)))
          throw new BotResourceGrantError("denied");
        source = await discover(signal);
        if (!source || signal?.aborted) throw new BotResourceGrantError("denied");
      }
      return db.transaction().execute(tx => lockedSet(tx, input, source, signal));
    },
    async resolve(envelope: SlackThreadContextEnvelope, executor: QueryExecutorProvider) {
      if (envelope.ownerId !== ownerId || envelope.runtimeId !== runtimeId) return null;
      const rule = await readRule(executor, ownerId, runtimeId);
      if (!rule || rule.github.repositoryId !== repository.repositoryId || rule.github.fullName !== repository.fullName
        || !sourceMatches(rule, envelope) || !await options.isActiveManagedAgent(ownerId, rule.agentId)
        || !await pilotReviewPublicationCurrent(executor, rule)) return null;
      const reviewPolicy = await options.readReviewPolicy?.(rule.agentId);
      if (slackReviewPolicyIdentity(reviewPolicy) !== rule.policyIdentity) return null;
      return reviewPolicy === undefined ? rule : { ...rule, reviewPolicy };
    },
    async current(rule: SlackPilotReviewRule, executor?: QueryExecutorProvider) {
      if (rule.ownerId !== ownerId || rule.runtimeId !== runtimeId || rule.github.repositoryId !== repository.repositoryId
        || rule.github.fullName !== repository.fullName || !await options.isActiveManagedAgent(ownerId, rule.agentId)) return false;
      if (slackReviewPolicyIdentity(await options.readReviewPolicy?.(rule.agentId)) !== rule.policyIdentity) return false;
      return executor ? pilotReviewPublicationCurrent(executor, rule)
        : db.transaction().execute(tx => pilotReviewPublicationCurrent(tx, rule));
    },
  };
}

export type SlackPilotReviewRules = Awaited<ReturnType<typeof createSlackPilotReviewRules>>;
