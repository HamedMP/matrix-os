import { sql } from "kysely";
import { Hono } from "hono";
import { FUNDED_AI_RELAY_CANDIDATE } from "@matrix-os/contracts";
import { insertUserMachine } from "../../packages/platform/src/db.js";
import { buildPlatformRuntimeVerificationToken } from "../../packages/platform/src/platform-token.js";
import { createAiFundedRuntimeRoutes } from "../../packages/platform/src/ai-funded-policy-routes.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAiFundedUpstreamPreferenceRepository,
  loadAiFundedUpstreamPreferenceConfig,
} from "../../packages/platform/src/ai-funded-upstream-preference.js";
import { createAiFundedPolicyRepository } from "../../packages/platform/src/ai-funded-policy-repository.js";
import { migrateAiFunded } from "../../packages/platform/src/database/migrations/ai-funded.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import type { ServerFeatureFlags } from "../../packages/platform/src/feature-flags/server-flags.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./native-platform-db-test-helper.js";

const NOW = new Date("2026-10-14T12:00:00.000Z");
const VALID_THROUGH = "2026-10-21T12:00:00.000Z";
const OWNER_IDS = ["user_nima", "user_hamed", "user_stefan", "user_yuhan"];
const MODEL_ID = "anthropic/claude-sonnet-5";
const ENABLED_FLAGS: ServerFeatureFlags = {
  configured: true, evaluate: async () => true, onFlagChange: () => vi.fn(), shutdown: async () => undefined,
};

describe("funded AI upstream preference", () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  function repository(probeReady = true, routeFingerprint: string | null = "a".repeat(64), featureFlags = ENABLED_FLAGS,
    validThrough = VALID_THROUGH, pilot?: { ownerId: string; sourceSha: string }) {
    const observeBedrock = async () => ({
      ready: probeReady,
      checkedAt: NOW.toISOString(),
      staleAfter: new Date(NOW.getTime() + 30_000).toISOString(),
      ...(probeReady ? { priceValidThrough: VALID_THROUGH } : {}),
      ...(routeFingerprint === null ? {} : { bedrockRouteFingerprint: routeFingerprint }),
    });
    return createAiFundedUpstreamPreferenceRepository({
      db,
      now: () => NOW,
      selectionSecret: "upstream-selection-secret-for-tests-123",
      config: {
        enabled: true,
        ownerIds: OWNER_IDS,
        bedrockModelIds: [MODEL_ID],
        validThrough,
        ...(pilot ? { pilot } : {}),
      },
      readCachedBedrock: observeBedrock,
      featureFlags,
    });
  }

  function setDefault(defaultUpstream: "cloudflare" | "aws_bedrock", expectedRevision = 0) {
    return createAiFundedPolicyRepository({ db, credentialHashSecret: "a".repeat(32), now: () => NOW })
      .updateGlobalPolicy({ enabled: true, allowedModelIds: [MODEL_ID], expectedRevision, defaultUpstream });
  }

  it("validates the developer cohort independently of the Bedrock routing capability", () => {
    expect(loadAiFundedUpstreamPreferenceConfig({
      AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "true",
      AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS: OWNER_IDS.join(","),
      AI_FUNDED_BEDROCK_MODEL_IDS: JSON.stringify([MODEL_ID]),
      AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH: VALID_THROUGH,
    }, NOW)).toEqual({
      enabled: true,
      ownerIds: OWNER_IDS,
      bedrockModelIds: [MODEL_ID],
      validThrough: VALID_THROUGH,
    });
    expect(loadAiFundedUpstreamPreferenceConfig({}, NOW)).toEqual({ enabled: false });
    expect(() => loadAiFundedUpstreamPreferenceConfig({
      AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "true",
      AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS: "Nima,Hamed,Stefan,Yuhan",
      AI_FUNDED_BEDROCK_MODEL_IDS: JSON.stringify([MODEL_ID]),
      AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH: VALID_THROUGH,
    }, NOW)).toThrow(/misconfigured/i);
    expect(loadAiFundedUpstreamPreferenceConfig({
      AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "true",
      AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS: OWNER_IDS.join(","),
      AI_FUNDED_BEDROCK_MODEL_IDS: JSON.stringify([MODEL_ID]),
      AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH: NOW.toISOString(),
    }, NOW)).toEqual({ enabled: true, ownerIds: OWNER_IDS, bedrockModelIds: [MODEL_ID], validThrough: NOW.toISOString() });
    expect(loadAiFundedUpstreamPreferenceConfig({
      AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "true",
      AI_FUNDED_BEDROCK_MODEL_IDS: JSON.stringify([MODEL_ID]),
    }, NOW)).toEqual({ enabled: true, ownerIds: [], bedrockModelIds: [MODEL_ID] });
  });

  it("keeps a production pilot restricted to one active entitlement even when the flag is true for everyone", async () => {
    const pilot = { ownerId: "user_nima", sourceSha: "b".repeat(40) };
    const repo = repository(true, undefined, ENABLED_FLAGS, VALID_THROUGH, pilot);
    await setDefault("aws_bedrock");
    await expect(repo.getPilotRelaySource("user_nima")).resolves.toBe(pilot.sourceSha);
    await expect(repo.getPilotRelaySource("user_hamed")).resolves.toBeUndefined();
    await expect(repo.getPreference("user_hamed")).resolves.toBeNull();
    await expect(repo.resolveUpstream({ ownerId: "user_hamed", modelId: MODEL_ID }))
      .resolves.toMatchObject({ upstream: "cloudflare" });
    await expect(repo.resolveUpstream({ ownerId: "user_nima", modelId: MODEL_ID }))
      .resolves.toMatchObject({ upstream: "aws_bedrock" });

    const expired = repository(true, undefined, ENABLED_FLAGS, NOW.toISOString(), pilot);
    await expect(expired.getPilotRelaySource("user_nima")).resolves.toBeUndefined();
    await expect(expired.resolveUpstream({ ownerId: "user_nima", modelId: MODEL_ID }))
      .resolves.toMatchObject({ upstream: "cloudflare" });
  });

  it.each([
    { ownerId: "user_nima", negotiates: true, receivesCandidate: true },
    { ownerId: "user_hamed", negotiates: true, receivesCandidate: false },
    { ownerId: "user_nima", negotiates: false, receivesCandidate: false },
  ])("returns the pinned source only to the authorized supporting runtime ($ownerId, $negotiates)", async ({
    ownerId, negotiates, receivesCandidate,
  }) => {
    const sourceSha = "b".repeat(40);
    const platformSecret = "pilot-test-platform-secret".repeat(2);
    const repo = repository(true, undefined, ENABLED_FLAGS, VALID_THROUGH, { ownerId: "user_nima", sourceSha });
    const credentialPolicy = createAiFundedPolicyRepository({ db, credentialHashSecret: "a".repeat(32), now: () => NOW });
    const machine = { machineId: "pilot_machine", runtimeSlot: "primary", handle: "pilot" };
    await insertUserMachine(db, { ...machine, clerkUserId: ownerId, provisioningClass: "customer",
      status: "running", imageVersion: "v1", provisionedAt: NOW.toISOString(), activationState: "authorized" });
    await setDefault("cloudflare");
    await credentialPolicy.setRuntimePolicy({
      identity: { ownerId, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot },
      expectedRevision: 0, enabled: true, allowedModelIds: [MODEL_ID], expiresAt: null, monthlyBudgetMicrousd: 1000,
    });
    const app = new Hono().route("/internal/containers/:handle/ai", createAiFundedRuntimeRoutes({
      db, platformSecret, repository: credentialPolicy, upstreamPreferences: repo, now: () => NOW,
    }));
    const response = await app.request("/internal/containers/pilot/ai/funded-credential?runtimeSlot=primary", {
      method: "POST",
      body: JSON.stringify({ requestClass: "interactive" }),
      headers: { authorization: `Bearer ${buildPlatformRuntimeVerificationToken(machine, platformSecret)}`,
        "content-type": "application/json",
        ...(negotiates ? { [FUNDED_AI_RELAY_CANDIDATE.header]: FUNDED_AI_RELAY_CANDIDATE.version } : {}) },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).relaySourceSha).toBe(receivesCandidate ? sourceSha : undefined);
  });

  it("migrates an existing global policy to Cloudflare and preserves later operator choices on rerun", async () => {
    await sql`ALTER TABLE ai_funded_global_policy DROP COLUMN default_upstream`.execute(db.executor);
    await migrateAiFunded(db.executor);
    const readDefault = () => db.executor.selectFrom("ai_funded_global_policy").select("default_upstream")
      .where("policy_id", "=", "default").executeTakeFirstOrThrow();
    await expect(readDefault()).resolves.toEqual({ default_upstream: "cloudflare" });
    await setDefault("aws_bedrock");
    await migrateAiFunded(db.executor);
    await expect(readDefault()).resolves.toEqual({ default_upstream: "aws_bedrock" });
  });

  it("hides the capability from unentitled owners and defaults entitled owners to Cloudflare", async () => {
    const repo = repository();
    await expect(repo.getPreference("user_outsidecohort")).resolves.toBeNull();
    await expect(repo.getPreference("user_nima")).resolves.toEqual({
      selectedUpstream: "cloudflare",
      revision: 0,
      updatedAt: null,
      validThrough: VALID_THROUGH,
    });
  });

  it("gates discovery, writes and existing Bedrock selections on the live flag", async () => {
    let flag: boolean | undefined;
    const evaluate = vi.fn(async () => flag);
    const repo = repository(true, undefined, { configured: true, evaluate, onFlagChange: () => vi.fn(), shutdown: async () => undefined });
    const ownerId = "user_nima";
    const request = { ownerId, actorOwnerId: ownerId, idempotencyKey: "runtime_switch",
      expectedRevision: 0, selectedUpstream: "aws_bedrock" as const };
    await expect(repo.getPreference(ownerId)).resolves.toBeNull();
    await expect(repo.setPreference(request)).rejects.toMatchObject({ code: "not_found" });
    flag = true;
    await repo.setPreference(request);
    const selection = await repo.resolveUpstream({ ownerId, modelId: MODEL_ID });
    expect(selection.upstream).toBe("aws_bedrock");
    expect(evaluate).toHaveBeenCalledWith("funded-ai-bedrock-upstream", { distinctId: ownerId });
    flag = false;
    await expect(repo.getEntitledBedrockModelIds(ownerId)).resolves.toEqual([]);
    await expect(repo.getPreferenceView(ownerId)).resolves.toBeNull();
    await expect(repo.verifyUpstream({ ownerId, modelId: MODEL_ID, selection })).resolves.toBe(false);
    await expect(repo.resolveUpstream({ ownerId, modelId: MODEL_ID })).resolves.toMatchObject({ upstream: "cloudflare" });
  });

  it("routes an ordinary customer to the qualified default without exposing the developer setting", async () => {
    const ownerId = "user_outsidecohort";
    await setDefault("aws_bedrock");
    const repo = repository();
    await expect(repo.getPreferenceView(ownerId)).resolves.toBeNull();
    await expect(repo.getEntitledBedrockModelIds(ownerId)).resolves.toEqual([]);
    await expect(repo.getEntitledBedrockModelIds(ownerId, true)).resolves.toEqual([MODEL_ID]);
    const selection = await repo.resolveUpstream({ ownerId, modelId: MODEL_ID });
    expect(selection).toMatchObject({ upstream: "aws_bedrock", preferenceRevision: 0 });
    await expect(repo.verifyUpstream({ ownerId, modelId: MODEL_ID, selection })).resolves.toBe(true);
    await expect(repo.setPreference({
      ownerId, actorOwnerId: ownerId, idempotencyKey: "outside-cohort",
      expectedRevision: 0, selectedUpstream: "cloudflare",
    })).rejects.toMatchObject({ code: "not_found" });
    await expect(repository(false).resolveUpstream({ ownerId, modelId: MODEL_ID }))
      .resolves.toMatchObject({ upstream: "cloudflare" });
  });

  it("preserves an explicit developer choice and revokes customer selections when the flag turns off", async () => {
    const ownerId = "user_outsidecohort";
    let active = true;
    await setDefault("aws_bedrock");
    const repo = repository(true, undefined, { ...ENABLED_FLAGS, evaluate: async () => active });
    await expect(repo.getPreference("user_nima")).resolves.toMatchObject({ selectedUpstream: "aws_bedrock" });
    await repo.setPreference({
      ownerId: "user_nima", actorOwnerId: "user_nima", idempotencyKey: "developer-override",
      expectedRevision: 0, selectedUpstream: "cloudflare",
    });
    await expect(repo.resolveUpstream({ ownerId: "user_nima", modelId: MODEL_ID })).resolves.toMatchObject({ upstream: "cloudflare" });
    const selection = await repo.resolveUpstream({ ownerId, modelId: MODEL_ID });
    expect(selection.upstream).toBe("aws_bedrock");
    active = false;
    await expect(repo.verifyUpstream({ ownerId, modelId: MODEL_ID, selection })).resolves.toBe(false);
    await expect(repo.resolveUpstream({ ownerId, modelId: MODEL_ID })).resolves.toMatchObject({ upstream: "cloudflare" });
  });

  it("keeps the DB default active with an expired developer cohort and fences old inherited proofs", async () => {
    await setDefault("aws_bedrock");
    const repo = repository(true, undefined, ENABLED_FLAGS, NOW.toISOString());
    const ownerId = "user_nima";
    await expect(repo.getPreference(ownerId)).resolves.toBeNull();
    const selection = await repo.resolveUpstream({ ownerId, modelId: MODEL_ID });
    expect(selection.upstream).toBe("aws_bedrock");
    await expect(repo.verifyUpstream({ ownerId, modelId: MODEL_ID, selection })).resolves.toBe(true);
    await setDefault("cloudflare", 1);
    await expect(repo.resolveUpstream({ ownerId, modelId: MODEL_ID })).resolves.toMatchObject({ upstream: "cloudflare" });
    await setDefault("aws_bedrock", 2);
    await expect(repo.verifyUpstream({ ownerId, modelId: MODEL_ID, selection })).resolves.toBe(false);
  });

  it("atomically updates the preference and its audit with optimistic concurrency", async () => {
    const repo = repository();
    await expect(repo.setPreference({
      ownerId: "user_nima",
      actorOwnerId: "user_nima",
      idempotencyKey: "preference_1",
      expectedRevision: 0,
      selectedUpstream: "aws_bedrock",
    })).resolves.toMatchObject({ selectedUpstream: "aws_bedrock", revision: 1 });

    await expect(repo.setPreference({
      ownerId: "user_nima",
      actorOwnerId: "user_nima",
      idempotencyKey: "preference_2",
      expectedRevision: 0,
      selectedUpstream: "cloudflare",
    })).rejects.toMatchObject({ code: "revision_conflict" });
    await expect(repo.setPreference({
      ownerId: "user_outsidecohort",
      actorOwnerId: "user_outsidecohort",
      idempotencyKey: "preference_3",
      expectedRevision: 0,
      selectedUpstream: "aws_bedrock",
    })).rejects.toMatchObject({ code: "not_found" });

    expect(await db.executor.selectFrom("ai_funded_upstream_preference_audit").selectAll().execute())
      .toEqual([expect.objectContaining({
        owner_id: "user_nima",
        actor_owner_id: "user_nima",
        previous_upstream: "cloudflare",
        selected_upstream: "aws_bedrock",
        previous_revision: 0,
        revision: 1,
      })]);
  });

  it("selects Bedrock only for a current entitled preference, exact model, and healthy authenticated probe", async () => {
    const repo = repository();
    await repo.setPreference({ ownerId: "user_nima", actorOwnerId: "user_nima", idempotencyKey: "preference_1",
      expectedRevision: 0, selectedUpstream: "aws_bedrock" });

    const selected = await repo.resolveUpstream({ ownerId: "user_nima", modelId: MODEL_ID });
    expect(selected).toMatchObject({
      upstream: "aws_bedrock",
      bedrockRouteFingerprint: "a".repeat(64),
      preferenceRevision: 1,
      checkedAt: NOW.toISOString(),
      staleAfter: new Date(NOW.getTime() + 30_000).toISOString(),
    });
    expect(selected.proof).toMatch(/^[a-f0-9]{64}$/);
    await expect(repo.verifyUpstream({ ownerId: "user_nima", modelId: MODEL_ID, selection: selected }))
      .resolves.toBe(true);
    await expect(repo.verifyUpstream({ ownerId: "user_hamed", modelId: MODEL_ID, selection: selected }))
      .resolves.toBe(false);

    await expect(repo.verifyUpstream({ ownerId: "user_nima", modelId: MODEL_ID,
      selection: { ...selected, bedrockRouteFingerprint: "b".repeat(64) } })).resolves.toBe(false);
    await expect(repository(true, null).resolveUpstream({ ownerId: "user_nima", modelId: MODEL_ID }))
      .resolves.toMatchObject({ upstream: "cloudflare" });

    await expect(repo.resolveUpstream({ ownerId: "user_nima", modelId: "anthropic/other" }))
      .resolves.toMatchObject({ upstream: "cloudflare" });
    await expect(repository(false).resolveUpstream({ ownerId: "user_nima", modelId: MODEL_ID }))
      .resolves.toMatchObject({ upstream: "cloudflare" });
    await expect(repo.resolveUpstream({ ownerId: "user_outsidecohort", modelId: MODEL_ID }))
      .resolves.toMatchObject({ upstream: "cloudflare" });
    await expect(repo.getPreferenceView("user_nima")).resolves.toMatchObject({
      effectiveUpstream: "aws_bedrock",
      effectiveBedrockModelIds: [MODEL_ID],
    });
    await expect(repository(false).getPreferenceView("user_nima")).resolves.toMatchObject({
      effectiveUpstream: "cloudflare",
      effectiveBedrockModelIds: [],
    });
  });

  it("accepts a fresh Bedrock observation timestamped after the probe begins", async () => {
    let observedNow = NOW.getTime();
    const repo = createAiFundedUpstreamPreferenceRepository({
      db,
      featureFlags: ENABLED_FLAGS,
      now: () => new Date(observedNow),
      selectionSecret: "upstream-selection-secret-for-tests-123",
      config: {
        enabled: true,
        ownerIds: OWNER_IDS,
        bedrockModelIds: [MODEL_ID],
        validThrough: VALID_THROUGH,
      },
      readCachedBedrock: async () => {
        observedNow += 1_000;
        return {
          ready: true,
          checkedAt: new Date(observedNow).toISOString(),
          staleAfter: new Date(observedNow + 30_000).toISOString(),
          priceValidThrough: VALID_THROUGH, bedrockRouteFingerprint: "a".repeat(64),
        };
      },
    });
    await repo.setPreference({ ownerId: "user_nima", actorOwnerId: "user_nima",
      idempotencyKey: "fresh_probe", expectedRevision: 0, selectedUpstream: "aws_bedrock" });

    await expect(repo.resolveUpstream({ ownerId: "user_nima", modelId: MODEL_ID }))
      .resolves.toMatchObject({ upstream: "aws_bedrock", checkedAt: "2026-10-14T12:00:01.000Z" });
  });

  it("replays an applied preference mutation by durable idempotency key", async () => {
    const repo = repository();
    const mutation = { ownerId: "user_nima", actorOwnerId: "user_nima",
      idempotencyKey: "durable_retry", expectedRevision: 0, selectedUpstream: "aws_bedrock" as const };
    await expect(repo.setPreference(mutation)).resolves.toMatchObject({ revision: 1 });
    await expect(repo.setPreference(mutation)).resolves.toMatchObject({ revision: 1 });
    expect(await db.executor.selectFrom("ai_funded_upstream_preference_audit")
      .selectAll().execute()).toHaveLength(1);
    await expect(repo.setPreference({ ...mutation, selectedUpstream: "cloudflare" }))
      .rejects.toMatchObject({ code: "idempotency_conflict" });
  });
});
