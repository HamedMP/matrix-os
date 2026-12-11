import { createHash, randomUUID } from "node:crypto";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  CHAT_EXPECTED_TARGET_HEADER,
  NATIVE_LOGIN_ADOPTION_PATH,
  NativeLoginAdoptionRequestSchema,
  NativeLoginAdoptionResultSchema,
  NativeLoginAdoptionReviewSchema,
  parseChatExpectedTargetHeader,
  type ChatDefaultsWriteTarget,
  type NativeLoginHarness,
  type NativeLoginAdoptionRow,
} from "@matrix-os/contracts";
import { processRuntimeIdentity, type RuntimeIdentitySource } from "../chat/expected-target.js";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";
import type { readFirstRunProviderChoices } from "./first-run-provider-choices.js";
import type { NativeLoginAdoptionStore, NativeLoginCandidate } from "./native-login-adoption.js";
import { ProviderSettingsStoreError } from "./provider-settings-errors.js";

const path = NATIVE_LOGIN_ADOPTION_PATH.slice("/api/ai".length);
const OFFER_MAX_AGE_MS = 60_000;
const MAX_OFFERS = 16;
const MAX_ACTIVE = 2;
const EmptySchema = z.object({}).strict();

type AdoptionVariables = { adoptionTarget: ChatDefaultsWriteTarget; adoptionPrincipal: RequestPrincipal };

type Offer = {
  target: ChatDefaultsWriteTarget;
  expiresAt: number;
  revision: number;
  candidates: Array<NativeLoginCandidate & { id: string }>;
};

function sameTarget(left: ChatDefaultsWriteTarget, right: ChatDefaultsWriteTarget): boolean {
  return left.ownerId === right.ownerId && left.machineId === right.machineId && left.runtimeSlot === right.runtimeSlot;
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function createNativeLoginAdoptionRoutes(options: {
  runtimeOwnerId: string | null;
  runtimeIdentity?: RuntimeIdentitySource;
  getPrincipal(c: Context): RequestPrincipal | null;
  enabled(): boolean | Promise<boolean>;
  store: NativeLoginAdoptionStore;
  readChoices?: (principal: RequestPrincipal, signal: AbortSignal) => ReturnType<typeof readFirstRunProviderChoices>;
  readNativeModels?: (principal: RequestPrincipal, rows: NativeLoginAdoptionRow[], signal: AbortSignal) => Promise<NativeLoginAdoptionRow[]>;
  now?: () => number;
  invalidate?(ownerId: string, harness: NativeLoginHarness): void;
}) {
  const app = new Hono<{ Variables: AdoptionVariables }>();
  const now = options.now ?? Date.now;
  const runtimeIdentity = options.runtimeIdentity ?? processRuntimeIdentity;
  const offers = new Map<string, Offer>();
  const active = new Map<string, string>();
  let preparing = 0;
  const prune = () => {
    for (const [id, offer] of offers) if (offer.expiresAt <= now()) offers.delete(id);
  };
  const guard: MiddlewareHandler<{ Variables: AdoptionVariables }> = async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    const principal = options.getPrincipal(c);
    if (!principal) return c.json({ error: "unauthorized" }, 401);
    if (!isInteractiveOwnerPrincipal(c, principal) || principal.userId !== options.runtimeOwnerId) return c.json({ error: "forbidden" }, 403);
    const expected = parseChatExpectedTargetHeader(c.req.header(CHAT_EXPECTED_TARGET_HEADER));
    if (expected.status !== "present") return c.json({ error: "invalid_request" }, 400);
    const runtime = runtimeIdentity();
    if (!runtime.machineId) return c.json({ error: "unavailable" }, 503);
    if (!sameTarget(expected.target, { ownerId: principal.userId, machineId: runtime.machineId, runtimeSlot: runtime.runtimeSlot })) {
      return c.json({ error: "target_changed" }, 409);
    }
    if (!await options.enabled()) return c.json({ error: "unavailable" }, 503);
    c.set("adoptionTarget", expected.target);
    c.set("adoptionPrincipal", principal);
    return next();
  };
  app.use(`${path}/*`, bodyLimit({ maxSize: 2048 }), guard);
  app.onError((error, c) => {
    if (error instanceof ProviderSettingsStoreError && error.code === "idempotency_conflict") return c.json({ error: "idempotency_conflict" }, 409);
    console.warn("[native-login-adoption] Request unavailable:", error.name);
    return c.json({ error: "unavailable" }, 503);
  });
  async function json(c: Context) {
    try { return await c.req.json(); }
    catch (error: unknown) {
      if (error instanceof SyntaxError) return undefined;
      throw error;
    }
  }
  app.post(`${path}/prepare`, async c => {
    if (!EmptySchema.safeParse(await json(c)).success) return c.json({ error: "invalid_request" }, 400);
    prune();
    if (preparing >= MAX_ACTIVE || offers.size + preparing >= MAX_OFFERS) return c.json({ error: "busy" }, 429);
    preparing += 1;
    try {
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(15_000)]);
      const [review, choices] = await Promise.all([
        options.store.prepareNativeLoginAdoption(signal),
        options.readChoices?.(c.get("adoptionPrincipal"), signal),
      ]);
      const rows = await options.readNativeModels?.(c.get("adoptionPrincipal"), review.rows, signal) ?? review.rows;
      signal.throwIfAborted();
      if (review.candidates.length === 0) return c.json(NativeLoginAdoptionReviewSchema.parse({
        rows, loginDiscovery: review.loginDiscovery, choices, offer: null,
      }));
      const id = randomUUID();
      const expiresAt = now() + OFFER_MAX_AGE_MS;
      const candidates = review.candidates.map(candidate => ({ ...candidate, id: randomUUID() }));
      const result = NativeLoginAdoptionReviewSchema.parse({ rows, choices,
        offer: { id, expiresAt: new Date(expiresAt).toISOString(), logins: candidates.map(({ id, harness }) => ({ id, harness, label: harness === "claude" ? "Claude" : "Codex" })) } });
      offers.set(id, { expiresAt, candidates, revision: review.revision, target: c.get("adoptionTarget") });
      return c.json(result);
    } finally { preparing -= 1; }
  });
  const handleAttempt = async (c: Context<{ Variables: AdoptionVariables }>, reconcile: boolean) => {
    const parsed = NativeLoginAdoptionRequestSchema.safeParse(await json(c));
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    const { offerId, loginIds, idempotencyKey } = parsed.data;
    const target = c.get("adoptionTarget");
    const key = `onboarding-native-${hash([target.ownerId, target.machineId, target.runtimeSlot, idempotencyKey])}`;
    const payloadHash = hash([offerId, loginIds]);
    const pending = active.get(key);
    if (pending) return pending === payloadHash ? c.json({ status: "pending" }, 202) : c.json({ error: "idempotency_conflict" }, 409);
    prune();
    const offer = offers.get(offerId);
    const candidates = offer?.candidates.filter(candidate => loginIds.includes(candidate.id));
    if (offer && (!sameTarget(offer.target, target) || candidates?.length !== loginIds.length)) return c.json({ status: "review_required" }, 409);
    if (reconcile) {
      // Ignore a late original dispatch after a newer view was told no attempt
      // existed. There is no durable mutation or provider call on reconciliation.
      if (offer) offers.delete(offerId);
      const result = await options.store.reconcileNativeLoginAdoption({ key, payloadHash, loginIds });
      return c.json(NativeLoginAdoptionResultSchema.parse(result));
    }
    if (active.size >= MAX_ACTIVE) return c.json({ error: "busy" }, 429);
    active.set(key, payloadHash);
    try {
      const result = NativeLoginAdoptionResultSchema.parse(await options.store.applyNativeLoginAdoption({ key, payloadHash, loginIds,
        ...(offer && candidates ? { offer: { revision: offer.revision, candidates, isCurrent: async () => {
          const runtime = runtimeIdentity();
          return await options.enabled() && !c.req.raw.signal.aborted && offer.expiresAt > now() && runtime.machineId === target.machineId && runtime.runtimeSlot === target.runtimeSlot;
        } } } : {}) }));
      if (result.status === "settled" && candidates) {
        offers.delete(offerId);
        for (const candidate of candidates) options.invalidate?.(target.ownerId, candidate.harness);
      }
      return c.json(result);
    } finally { active.delete(key); }
  };
  app.post(`${path}/adopt`, c => handleAttempt(c, false));
  app.post(`${path}/reconcile`, c => handleAttempt(c, true));
  return app;
}
