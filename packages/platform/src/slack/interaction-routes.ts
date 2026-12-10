import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import { matrixChatHandoffUrl, SLACK_ACTION_ID, SLACK_PROMPT_COPY } from "@matrix-os/contracts";
import { authorizeSlackDestination } from "./destination-authority.js";
import { decryptSlackToken, verifySlackSignature } from "./security.js";
import { SlackAppIdSchema, SlackChannelIdSchema, SlackHomeAuthorityRevoked, SlackTeamIdSchema, SlackUserIdSchema, type SlackReplyDestination } from "./types.js";
import type { SlackAppRouteOptions } from "./routes.js";
import { SLACK_ROUTES_FLAG, type MessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import { hashSlackActionToken, type SlackProgressDatabase } from "./progress-routes.js";

class SlackDecisionRelayPaused extends Error {}

export type SlackDecision = "approve" | "decline" | "opt_in" | "skip";
export interface SlackDecisionRelay {
  /** Deliver one decision to the owner computer's canonical approval writer; "already_decided" when another surface won (R-X3). */
  (input: { appId: string; teamId: string; eventId: string; ownerId: string; chatId: string; runId: string; approvalId: string;
    lookupOnly?: true; decision: SlackDecision; destination: SlackReplyDestination; signal: AbortSignal;
    verifyAuthority: () => Promise<boolean> }): Promise<"applied" | "already_decided" | "open_chat">;
}

const PayloadSchema = z.object({
  type: z.literal("block_actions"),
  api_app_id: SlackAppIdSchema,
  team: z.object({ id: SlackTeamIdSchema }).passthrough(),
  user: z.object({ id: SlackUserIdSchema }).passthrough(),
  channel: z.object({ id: SlackChannelIdSchema }).passthrough().optional(),
  actions: z.array(z.object({ action_id: z.string().max(120) }).passthrough()).min(1).max(5),
}).passthrough();
const LEASE_MS = 30_000;
/** Shorter than the lease, so a relay normally ends before another attempt may claim the prompt. */
const RELAY_TIMEOUT_MS = 20_000;
const RECOVERY_BATCH = 25;
type Prompt = SlackProgressDatabase["slack_interaction_prompts"];

/** Slack notices waiting to be sent. Past the cap a notice is skipped; a decision never is. */
export const SLACK_INTERACTION_FOLLOW_UPS = 256;
/** Relays started straight from a click. Past the cap the claimed decision waits for `recoverInteractions()`. */
export const SLACK_INTERACTION_RELAYS = 64;

/**
 * Spec 2795 B2 (R-S5, R-X3): `POST /webhooks/slack/interactions`. Verifies the raw-body signature and app,
 * counts a click only from the requester's own Slack user, and records the decision exactly once before
 * answering 200 inside Slack's 3 s budget.
 *
 * The claimed row (`deciding`, with its decision, claim token and lease) is the durable work record. A relay
 * runs right after the click when a slot is free; `recoverInteractions()` relays every claim whose lease
 * ran out (restart, crash, no free slot). Each relay re-checks the requester's live link and destination
 * immediately before it calls the owner computer, and each settlement names its claim token.
 */
export function createSlackInteractionRoutes(options: SlackAppRouteOptions & { db: Kysely<SlackProgressDatabase>; relayDecision: SlackDecisionRelay; gate?: MessagingFeatureGate;
  relayCapacity?: number }) {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  const relayCapacity = options.relayCapacity ?? SLACK_INTERACTION_RELAYS;
  const inFlight = new Set<Promise<void>>();
  const relays = new Set<Promise<void>>();
  let recovering: Promise<void> | undefined;
  let closed = false;

  async function editDecidedPrompt(input: { token: string; channelId: string; ts: string | null; text: string }) {
    if (!input.ts || !options.api.updateMessage) return;
    try { await options.api.updateMessage({ token: input.token, channelId: input.channelId, ts: input.ts, text: input.text }); }
    catch (error: unknown) { console.warn("[slack] prompt edit failed", error instanceof Error ? error.name : "UnknownError"); }
  }
  async function ephemeral(token: string, channelId: string, userId: string, text: string) {
    if (!options.api.postEphemeral) return;
    try { await options.api.postEphemeral({ token, channelId, userId, text }); }
    catch (error: unknown) { console.warn("[slack] ephemeral notice failed", error instanceof Error ? error.name : "UnknownError"); }
  }
  /** Bounded, and only for notices to someone whose click decided nothing. */
  function later(work: () => Promise<void>) {
    if (inFlight.size >= SLACK_INTERACTION_FOLLOW_UPS) { console.warn("[slack] interaction follow-ups at capacity"); return; }
    const task = work().catch((error: unknown) => { console.warn("[slack] interaction follow-up failed", error instanceof Error ? error.name : "UnknownError"); });
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task));
  }

  /** Resolve or release only the claim that relayed this exact choice. */
  async function settle(prompt: Prompt, claimToken: string, decision: SlackDecision, outcome: "decided" | "retry"): Promise<boolean> {
    const values = outcome === "decided" ? { state: "decided" as const, lease_until: null } : { lease_until: now() };
    const settled = await options.db.updateTable("slack_interaction_prompts").set({ ...values, claim_token: null })
      .where("token_hash", "=", prompt.token_hash).where("state", "=", "deciding").where("claim_token", "=", claimToken)
      .where("decision", "=", decision)
      .returning("token_hash").executeTakeFirst();
    return Boolean(settled);
  }

  async function sendApprovalHandoff(prompt: Prompt, durable = false) {
    const key = { appId: prompt.app_id, teamId: prompt.team_id, eventId: prompt.event_id };
    const live = await authorizeSlackDestination(options, key, prompt.owner_id);
    if (!live || live.destination.slackUserId !== prompt.requester_slack_user || live.destination.channelId !== prompt.channel_id) return false;
    if (options.gate && !await options.gate.isEnabled(SLACK_ROUTES_FLAG, live.installed.organizationId)) return false;
    const token = decryptSlackToken(live.installed.encryptedBotToken, options.config.tokenEncryptionKey, `${key.appId}:${key.teamId}`);
    const url = matrixChatHandoffUrl(options.config.publicBaseUrl, prompt.chat_id);
    try {
      const text = `Review this approval in Matrix. ${url}`;
      if (durable) {
        await options.api.postMessage({ token, channelId: prompt.requester_slack_user, text, signal: AbortSignal.timeout(RELAY_TIMEOUT_MS) });
      } else {
        if (!options.api.postEphemeral) return false;
        await options.api.postEphemeral({ token, channelId: prompt.channel_id, userId: prompt.requester_slack_user, text });
      }
      return true;
    } catch (error: unknown) {
      console.warn("[slack] approval handoff unavailable", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }

  async function getLinkGeneration(destination: SlackReplyDestination): Promise<string | null> {
    const link = await options.repository.getLink(destination.appId, destination.teamId, destination.slackUserId);
    if (link?.actorId !== destination.actorId || link.organizationId !== destination.organizationId) return null;
    if (destination.linkGeneration && destination.linkGeneration !== link.generation) return null;
    return link.generation;
  }

  async function relayClaim(prompt: Prompt, claimToken: string, decision: SlackDecision): Promise<void> {
    const key = { appId: prompt.app_id, teamId: prompt.team_id, eventId: prompt.event_id };
    let token: string | null = null;
    let outcome: "open_chat" | "applied" | "already_decided" | "failed" | "denied";
    try {
      const live = await authorizeSlackDestination(options, key, prompt.owner_id);
      const installed = live?.installed ?? await options.repository.getInstallation(key.appId, key.teamId);
      if (installed?.state === "active") token = decryptSlackToken(installed.encryptedBotToken, options.config.tokenEncryptionKey, `${key.appId}:${key.teamId}`);
      if (!live || live.destination.slackUserId !== prompt.requester_slack_user) outcome = "denied";
      else {
        const { destination } = live;
        const checkGate = async () => {
          if (options.gate && !await options.gate.isEnabled(SLACK_ROUTES_FLAG, destination.organizationId)) throw new SlackDecisionRelayPaused();
        };
        await checkGate();
        const linkGeneration = await getLinkGeneration(destination);
        if (!linkGeneration) throw new SlackHomeAuthorityRevoked();
        // The original buttons remain usable after a failed or interrupted relay. A text-only
        // Slack edit would discard their blocks, and a restarted worker has only the token hash.
        if (token) await ephemeral(token, prompt.channel_id, prompt.requester_slack_user, SLACK_PROMPT_COPY.working);
        const verifyAuthority = async () => {
          await checkGate();
          if (!await options.isCurrentMember({ actorId: destination.actorId, organizationId: destination.organizationId })) return false;
          // Name the same claim, link incarnation, receipt, installation and binding in one live read.
          const at = now();
          const checked = await sql<{ authorized: boolean }>`SELECT EXISTS (
            SELECT 1 FROM slack_interaction_prompts p
            JOIN slack_employee_links l ON l.app_id = p.app_id AND l.team_id = p.team_id AND l.slack_user_id = p.requester_slack_user
            JOIN slack_installations i ON i.app_id = p.app_id AND i.team_id = p.team_id
            JOIN slack_event_receipts r ON r.app_id = p.app_id AND r.team_id = p.team_id AND r.event_id = p.event_id
            WHERE p.token_hash = ${prompt.token_hash} AND p.state = 'deciding' AND p.claim_token = ${claimToken}
              AND p.decision = ${decision} AND p.lease_until > ${at} AND p.expires_at > ${at}
              AND l.actor_id = ${destination.actorId} AND l.organization_id = ${destination.organizationId} AND l.generation = ${linkGeneration}::uuid
              AND i.state = 'active' AND i.generation = ${destination.installationGeneration} AND i.organization_id = l.organization_id
              AND r.state = 'completed' AND r.expires_at > ${at} AND r.destination_owner_id = ${prompt.owner_id}
              AND r.destination_runtime_id = ${destination.runtimeId ?? null} AND r.actor_id = l.actor_id
              AND r.slack_user_id = l.slack_user_id AND r.organization_id = l.organization_id AND r.installation_generation = i.generation
              AND r.channel_id = ${destination.channelId} AND r.scope_id IS NOT DISTINCT FROM ${destination.scopeId}::uuid
              AND (r.scope_id IS NULL OR EXISTS (SELECT 1 FROM slack_channel_bindings b
                WHERE b.app_id = r.app_id AND b.team_id = r.team_id AND b.channel_id = r.channel_id
                  AND b.organization_id = r.organization_id AND b.scope_id = r.scope_id AND b.approved_output))
          ) AS authorized`.execute(options.db);
          return checked.rows[0]?.authorized === true;
        };
        if (!await verifyAuthority()) throw new SlackHomeAuthorityRevoked();
        const lookupOnly = (decision === "approve" || decision === "decline") && !prompt.allowed_decisions?.includes(decision);
        outcome = await options.relayDecision({ ...(lookupOnly ? { lookupOnly: true } : {}), destination, ...key, ownerId: prompt.owner_id, chatId: prompt.chat_id, runId: prompt.run_id,
          approvalId: prompt.approval_id, decision, signal: AbortSignal.timeout(RELAY_TIMEOUT_MS), verifyAuthority });
      }
    } catch (error: unknown) {
      if (error instanceof SlackDecisionRelayPaused) return;
      outcome = error instanceof SlackHomeAuthorityRevoked ? "denied" : "failed";
      if (outcome === "failed") console.warn("[slack] decision relay failed", error instanceof Error ? error.name : "UnknownError");
    }
    if (outcome === "applied" || outcome === "already_decided" || outcome === "open_chat") {
      if (outcome === "open_chat" && !await sendApprovalHandoff(prompt, true)) {
        await settle(prompt, claimToken, decision, "retry");
        return;
      }
      if (!await settle(prompt, claimToken, decision, "decided") || !token) return;
      const label = outcome === "open_chat" ? "Review this approval in Matrix."
        : outcome === "already_decided" ? SLACK_PROMPT_COPY.alreadyDecided
        : { approve: SLACK_PROMPT_COPY.approved, decline: SLACK_PROMPT_COPY.declined, opt_in: SLACK_PROMPT_COPY.optedIn, skip: SLACK_PROMPT_COPY.skipped }[decision];
      await editDecidedPrompt({ token, channelId: prompt.channel_id, ts: prompt.message_ts, text: label });
      return;
    }
    // The relay may have applied the choice before its response was lost. Keep the same choice for retry.
    if (!await settle(prompt, claimToken, decision, "retry") || !token) return;
    const copy = outcome === "denied" ? SLACK_PROMPT_COPY.denied : SLACK_PROMPT_COPY.relayFailed;
    await ephemeral(token, prompt.channel_id, prompt.requester_slack_user, copy);
  }

  /**
   * Relay claimed decisions whose lease ran out: the process restarted, the relay never settled, or no relay
   * slot was free at the click. Call it from the periodic Slack sweep. Safe to run on several instances:
   * taking a claim over is one conditional write, so each expired claim goes to one of them.
   */
  function recoverInteractions(): Promise<void> {
    if (closed) return Promise.resolve();
    recovering ??= (async () => {
      const at = now();
      const due = await options.db.selectFrom("slack_interaction_prompts").selectAll().where("state", "=", "deciding")
        .where("lease_until", "<=", at).where("expires_at", ">", at)
        .orderBy("lease_until").limit(RECOVERY_BATCH).execute();
      for (const prompt of due) {
        if (closed) return;
        if (!prompt.decision) continue;
        const installed = await options.repository.getInstallation(prompt.app_id, prompt.team_id);
        if (installed?.state === "active" && options.gate && !await options.gate.isEnabled(SLACK_ROUTES_FLAG, installed.organizationId)) {
          // Pause this claim without dropping it or letting a page of paused claims block other workspaces.
          await options.db.updateTable("slack_interaction_prompts").set({ lease_until: new Date(at.getTime() + LEASE_MS) })
            .where("token_hash", "=", prompt.token_hash).where("state", "=", "deciding").where("lease_until", "<=", at).execute();
          continue;
        }
        const claimToken = randomUUID();
        const claimedAt = now();
        const taken = await options.db.updateTable("slack_interaction_prompts").set({ claim_token: claimToken, lease_until: new Date(claimedAt.getTime() + LEASE_MS) })
          .where("token_hash", "=", prompt.token_hash).where("state", "=", "deciding").where("lease_until", "<=", at)
          .where("expires_at", ">", claimedAt).where("decision", "=", prompt.decision).returning("token_hash").executeTakeFirst();
        if (!taken) continue;
        try { await relayClaim(prompt, claimToken, prompt.decision); }
        catch (error: unknown) { console.warn("[slack] decision recovery failed", error instanceof Error ? error.name : "UnknownError"); }
      }
    })().finally(() => { recovering = undefined; });
    return recovering;
  }

  app.post("/webhooks/slack/interactions", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "invalid" }, 413) }), async (c) => {
    if (closed) return c.json({ error: "unavailable" }, 503);
    const raw = await c.req.text();
    if (!verifySlackSignature({ secret: options.config.signingSecret, body: raw, timestamp: c.req.header("x-slack-request-timestamp"),
      signature: c.req.header("x-slack-signature"), now: now() })) return c.json({ error: "forbidden" }, 401);
    let json: unknown;
    try { json = JSON.parse(new URLSearchParams(raw).get("payload") ?? ""); } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      return c.json({ error: "invalid" }, 422);
    }
    const payload = PayloadSchema.safeParse(json);
    if (!payload.success) return c.json({ error: "invalid" }, 422);
    if (payload.data.api_app_id !== options.config.appId) return c.json({ error: "forbidden" }, 403);
    const action = SLACK_ACTION_ID.exec(payload.data.actions[0]!.action_id);
    if (!action) return c.body(null, 200);
    const decision = action[1] as SlackDecision;
    const prompt = await options.db.selectFrom("slack_interaction_prompts").selectAll().where("token_hash", "=", hashSlackActionToken(action[2]!)).executeTakeFirst();
    const installed = await options.repository.getInstallation(options.config.appId, payload.data.team.id);
    if (!prompt || !installed || installed.state !== "active" || prompt.team_id !== payload.data.team.id || new Date(prompt.expires_at) <= now()) return c.body(null, 200);
    if (options.gate && !await options.gate.isEnabled(SLACK_ROUTES_FLAG, installed.organizationId)) return c.body(null, 200);
    const token = decryptSlackToken(installed.encryptedBotToken, options.config.tokenEncryptionKey, `${prompt.app_id}:${prompt.team_id}`);
    if (payload.data.user.id !== prompt.requester_slack_user) {
      later(() => ephemeral(token, prompt.channel_id, payload.data.user.id, SLACK_PROMPT_COPY.denied));
      return c.body(null, 200);
    }
    if ((prompt.kind === "approval") !== (decision === "approve" || decision === "decline")) return c.body(null, 200);
    if (prompt.state === "pending" && (decision==="approve" || decision==="decline") && !prompt.allowed_decisions?.includes(decision)) {
      later(async () => { await sendApprovalHandoff(prompt); });
      return c.body(null,200);
    }
    // The first click fixes the choice. Only a retry of the same choice can take over an expired claim.
    const at = now();
    const claimToken = randomUUID();
    const claimed = await options.db.updateTable("slack_interaction_prompts").set({ state: "deciding", decision, claim_token: claimToken, lease_until: new Date(at.getTime() + LEASE_MS) })
      .where("token_hash", "=", prompt.token_hash).where("expires_at", ">", at)
      .where((eb) => eb.or([
        eb.and([eb("state", "=", "pending"), eb("decision", "is", null)]),
        eb.and([eb("state", "=", "deciding"), eb("decision", "=", decision), eb("lease_until", "<=", at)]),
      ]))
      .returning("token_hash").executeTakeFirst();
    if (!claimed) {
      const message = prompt.state === "deciding" && prompt.allowed_decisions === null ? SLACK_PROMPT_COPY.working : SLACK_PROMPT_COPY.alreadyDecided;
      later(() => ephemeral(token, prompt.channel_id, payload.data.user.id, message));
      return c.body(null, 200);
    }
    if (relays.size >= relayCapacity) {
      console.warn("[slack] decision relays at capacity; the claim waits for recovery");
      return c.body(null, 200);
    }
    const relay = relayClaim(prompt, claimToken, decision)
      .catch((error: unknown) => { console.warn("[slack] decision relay failed", error instanceof Error ? error.name : "UnknownError"); });
    relays.add(relay);
    void relay.finally(() => relays.delete(relay));
    return c.body(null, 200);
  });
  return Object.assign(app, {
    recoverInteractions,
    async shutdown() { closed = true; await Promise.allSettled([...inFlight, ...relays, recovering]); },
  });
}
