import {
  FUNDED_CLOUDFLARE_PREVIEW_COHORT_MODEL_IDS, MANAGED_WORKERS_AI_MODEL_IDS, FundedBedrockRouteFingerprintSchema, fundedProductionRelayCandidateOrigin,
} from "@matrix-os/contracts";
import { randomUUID } from "node:crypto";
import {
  createSharedFundedProbeCache, fundedProbeCacheKey, REVIEWED_FUNDED_HEALTH_TTL_MS,
  SHARED_FUNDED_HEALTH_TTL_MS, type SharedProbeAttempt,
} from "./ai-funded-shared-probe-cache.js";
import { sql } from "kysely";
import { FUNDED_AI_READINESS_TIMEOUTS, IsoTimestampSchema, JEV_MODEL_ID, ProviderModelReferenceSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { PlatformDB } from "./db.js";
import { JevProbeRuntimeSchema, probeOwnerFundedJev, probeWithSignal, cancelProbeBody, type JevProbeRuntime, type JevProbeCredentials } from "./ai-funded-jev-probe.js";

export const FUNDED_PROBE_MODELS = [...MANAGED_WORKERS_AI_MODEL_IDS, "anthropic/claude-sonnet-5"] as const;
const MAX_PROBE_RESPONSE_BYTES = 1_024;
const POSITIVE_TTL_MS = 30_000;
const NEGATIVE_TTL_MS = 5_000;
// Admit one complete bounded text catalog plus the owner-funded Jev probe.
const MAX_PENDING_BUDGET_OPERATIONS = Math.max(8, FUNDED_PROBE_MODELS.length + 1);
const MAX_WAITERS_PER_MODEL = 32;
const MAX_EXPEDITED_PER_DAY = 200;
const MAX_EXPEDITED_PER_MINUTE = 2;
const pendingBudgetOperations = new Set<Promise<boolean>>();
const ReadyEvidenceSchema = z.object({
  ready: z.literal(true),
  priceValidThrough: IsoTimestampSchema,
  bedrockRouteFingerprint: FundedBedrockRouteFingerprintSchema.optional(),
}).strict();

export interface FundedModelProbeResult {
  ready: boolean;
  checkedAt: string;
  staleAfter: string;
  priceValidThrough?: string;
  bedrockRouteFingerprint?: string;
}
export interface FundedModelProbeCall {
  receiptId?: string;
  signal?: AbortSignal;
  deadlineAtMs?: number;
  runtime?: JevProbeRuntime;
  upstream?: "aws_bedrock";
}
export interface FundedModelProbeService {
  readCached?(modelId: string, call?: FundedModelProbeCall): Promise<FundedModelProbeResult>;
  probe(modelId: string, call?: FundedModelProbeCall): Promise<FundedModelProbeResult>;
  invalidateAfterUpstreamFailure?(modelId: string, version: string, observedAt: Date): Promise<void>;
}

export function loadFundedModelProbeLimits(env: NodeJS.ProcessEnv): { dailyLimit: number; minuteLimit: number } | undefined {
  const dailyLimit = Number(env.MATRIX_FUNDED_AI_MODEL_PROBE_DAILY_LIMIT);
  const minuteLimit = Number(env.MATRIX_FUNDED_AI_MODEL_PROBE_MINUTE_LIMIT);
  if (!Number.isSafeInteger(dailyLimit) || dailyLimit <= 0 || dailyLimit > 10_000
    || !Number.isSafeInteger(minuteLimit) || minuteLimit <= 0 || minuteLimit > 100
    || minuteLimit > dailyLimit) return undefined;
  return { dailyLimit, minuteLimit };
}

/** One conditional UPSERT atomically admits both daily and minute count.
 * PostgreSQL's conflicting-row lock serializes reservations across replicas. */
export async function reserveFundedModelProbe(input: {
  db: PlatformDB; now?: Date; dailyLimit: number; minuteLimit: number; deadlineMs?: number; expedited?: boolean;
}): Promise<boolean> {
  if (!Number.isSafeInteger(input.dailyLimit) || input.dailyLimit <= 0
    || !Number.isSafeInteger(input.minuteLimit) || input.minuteLimit <= 0) return false;
  const retryCount = input.expedited ? 1 : 0;
  const retryDailyLimit = Math.min(MAX_EXPEDITED_PER_DAY, Math.floor(input.dailyLimit / 6));
  const retryMinuteLimit = Math.min(MAX_EXPEDITED_PER_MINUTE, input.minuteLimit - FUNDED_PROBE_MODELS.length);
  if (retryCount && (retryDailyLimit <= 0 || retryMinuteLimit <= 0)) return false;
  if (pendingBudgetOperations.size >= MAX_PENDING_BUDGET_OPERATIONS) return false;
  const deadlineMs = Math.min(1_500, Math.max(1, input.deadlineMs ?? 1_500));
  const operation = (async () => {
    await input.db.ready;
    const admitted = await sql`
      with clock as (select coalesce(${input.now?.toISOString() ?? null}::timestamptz, statement_timestamp()) as observed_at),
      bucket as (select to_char(observed_at at time zone 'UTC', 'YYYY-MM-DD') as day_start,
        to_char(observed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as minute_start from clock)
      insert into ai_funded_model_probe_budget
        (budget_key, day_start, daily_limit, day_used, minute_start, minute_limit, minute_used,
          retry_day_start, retry_day_used, retry_minute_start, retry_minute_used)
      select 'global', bucket.day_start, ${input.dailyLimit}, 1, bucket.minute_start, ${input.minuteLimit}, 1,
        bucket.day_start, ${retryCount}, bucket.minute_start, ${retryCount} from bucket
      on conflict (budget_key) do update
        set day_start = excluded.day_start,
            daily_limit = excluded.daily_limit,
            day_used = case when ai_funded_model_probe_budget.day_start = excluded.day_start
              then ai_funded_model_probe_budget.day_used + 1 else 1 end,
            minute_start = excluded.minute_start,
            minute_limit = excluded.minute_limit,
            minute_used = case
              when ai_funded_model_probe_budget.minute_start = excluded.minute_start
                then ai_funded_model_probe_budget.minute_used + 1
              else 1
            end,
            retry_day_start = case when excluded.retry_day_used = 1 then excluded.retry_day_start
              else ai_funded_model_probe_budget.retry_day_start end,
            retry_day_used = case when excluded.retry_day_used = 0 then ai_funded_model_probe_budget.retry_day_used
              when ai_funded_model_probe_budget.retry_day_start = excluded.retry_day_start
                then ai_funded_model_probe_budget.retry_day_used + 1 else 1 end,
            retry_minute_start = case when excluded.retry_minute_used = 1 then excluded.retry_minute_start
              else ai_funded_model_probe_budget.retry_minute_start end,
            retry_minute_used = case when excluded.retry_minute_used = 0 then ai_funded_model_probe_budget.retry_minute_used
              when ai_funded_model_probe_budget.retry_minute_start = excluded.retry_minute_start
                then ai_funded_model_probe_budget.retry_minute_used + 1 else 1 end
        where (ai_funded_model_probe_budget.day_start < excluded.day_start
          or (ai_funded_model_probe_budget.day_start = excluded.day_start
            and ai_funded_model_probe_budget.daily_limit = excluded.daily_limit
            and ai_funded_model_probe_budget.minute_limit = excluded.minute_limit))
          and (ai_funded_model_probe_budget.day_start < excluded.day_start
            or ai_funded_model_probe_budget.day_used < excluded.daily_limit)
          and (ai_funded_model_probe_budget.minute_start < excluded.minute_start
            or (ai_funded_model_probe_budget.minute_start = excluded.minute_start
              and ai_funded_model_probe_budget.minute_used < excluded.minute_limit))
          and (excluded.retry_day_used = 0 or (
            (ai_funded_model_probe_budget.retry_day_start < excluded.retry_day_start
              or (ai_funded_model_probe_budget.retry_day_start = excluded.retry_day_start
                and ai_funded_model_probe_budget.retry_day_used < ${retryDailyLimit}))
            and (ai_funded_model_probe_budget.retry_minute_start < excluded.retry_minute_start
              or (ai_funded_model_probe_budget.retry_minute_start = excluded.retry_minute_start
                and ai_funded_model_probe_budget.retry_minute_used < ${retryMinuteLimit}))
          ))
      returning day_used
    `.execute(input.db.executor);
    return admitted.rows.length === 1;
  })().catch((error: unknown) => {
    console.warn("[funded-ai] Probe budget unavailable:", error instanceof Error ? error.name : typeof error);
    return false;
  });
  pendingBudgetOperations.add(operation);
  void operation.finally(() => { pendingBudgetOperations.delete(operation); });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), deadlineMs);
    })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function readReadyEvidence(response: Response, signal: AbortSignal): Promise<z.output<typeof ReadyEvidenceSchema> | undefined> {
  const length = response.headers.get("content-length");
  if (!response.ok || !response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_PROBE_RESPONSE_BYTES))) {
    cancelProbeBody(response.body); return undefined;
  }
  const reader = response.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const next = await probeWithSignal(() => reader.read(), signal);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_PROBE_RESPONSE_BYTES || chunks.length >= 4096) { cancelProbeBody(reader); return undefined; }
      chunks.push(next.value);
    }
  } catch (error) { cancelProbeBody(reader); throw error; }
  finally { reader.releaseLock(); }
  try {
    signal.throwIfAborted();
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    return ReadyEvidenceSchema.safeParse(value).data;
  } catch (error) {
    console.warn("[funded-ai] Invalid model probe response:", error instanceof Error ? error.name : typeof error);
    return undefined;
  }
}

/** A bounded, operator-funded route probe. Owner policy and ledger are never cached. */
export function createFundedModelProbeService(input: {
  db: PlatformDB;
  relayBaseUrl?: string;
  pilotRelaySourceSha?: string;
  relayControlToken?: string;
  dailyLimit?: number;
  minuteLimit?: number;
  fetchFn?: typeof fetch;
  now?: () => Date;
  budgetDeadlineMs?: number;
  reserveProbe?: typeof reserveFundedModelProbe;
  cloudflarePreviewEnabled?: boolean;
  credentials?: JevProbeCredentials;
  readPricingReview?: (modelId: string, signal: AbortSignal) => Promise<{ version: string; validThrough: string } | null>;
  bedrockModelIds?: readonly string[];
}): FundedModelProbeService {
  const parsedBedrockModels = z.array(ProviderModelReferenceSchema).max(8).safeParse(input.bedrockModelIds ?? []);
  if (!parsedBedrockModels.success || new Set(parsedBedrockModels.data).size !== parsedBedrockModels.data.length) {
    throw new Error("Funded AI model probe configuration is invalid");
  }
  const bedrockModels = new Set(parsedBedrockModels.data);
  const now = input.now ?? (() => new Date());
  const ordinaryModels = new Set<string>(input.cloudflarePreviewEnabled
    ? FUNDED_CLOUDFLARE_PREVIEW_COHORT_MODEL_IDS : FUNDED_PROBE_MODELS);
  const readPricingReview = input.readPricingReview;
  const reviewed = readPricingReview !== undefined;
  const shared = createSharedFundedProbeCache({ db: input.db, now, dbDeadlineMs: input.budgetDeadlineMs, reviewed });
  const MAX_KEYS = 128;
  const cache = new Map<string, FundedModelProbeResult>();
  interface PendingProbe {
    controller: AbortController;
    waiters: Map<symbol, { deadlineAtMs: number; signal?: AbortSignal }>;
    promise: Promise<FundedModelProbeResult>;
    probeId?: string;
  }
  const inFlight = new Map<string, PendingProbe>();
  function remember(key: string, result: FundedModelProbeResult): void {
    for (const [id, value] of cache) if (Date.parse(value.staleAfter) <= now().getTime()) cache.delete(id);
    cache.delete(key);
    if (cache.size >= MAX_KEYS) cache.delete(cache.keys().next().value!);
    cache.set(key, result);
  }
  const base = input.relayBaseUrl && URL.canParse(input.relayBaseUrl)
    ? new URL(input.relayBaseUrl) : undefined;
  const pilotOrigin = input.pilotRelaySourceSha
    ? fundedProductionRelayCandidateOrigin(input.relayBaseUrl ?? "", input.pilotRelaySourceSha)
    : undefined;
  if (pilotOrigin === null) throw new Error("Funded AI Bedrock pilot relay is misconfigured");
  const probeOrigin = (upstream: FundedModelProbeCall["upstream"]) =>
    upstream === "aws_bedrock" && pilotOrigin ? pilotOrigin : base!.origin;
  const enabled = base?.protocol === "https:" && !base.username && !base.password
    && base.pathname === "/" && !base.search && !base.hash
    && !!input.relayControlToken && input.relayControlToken.length >= 32
    && Number.isSafeInteger(input.dailyLimit) && (input.dailyLimit ?? 0) > 0
    && Number.isSafeInteger(input.minuteLimit) && (input.minuteLimit ?? 0) > 0;

  const unavailable = (): FundedModelProbeResult => {
    const checked = now().getTime();
    return { ready: false, checkedAt: new Date(checked).toISOString(), staleAfter: new Date(checked + NEGATIVE_TTL_MS).toISOString() };
  };
  async function readProbeIdentity(modelId: string, signal: AbortSignal, upstream?: FundedModelProbeCall["upstream"]) {
    const review = !upstream && readPricingReview
      ? await probeWithSignal(() => readPricingReview(modelId, signal), signal)
      : undefined;
    const expiry = review ? Date.parse(review.validThrough) : Number.POSITIVE_INFINITY;
    if (!upstream && reviewed && (!review?.version || !Number.isFinite(expiry) || expiry <= now().getTime())) return null;
    return {
      expiry,
      version: review?.version,
      key: fundedProbeCacheKey({ modelId: upstream ? `pinned:${upstream}:${modelId}` : modelId,
        relayOrigin: probeOrigin(upstream), controlToken: input.relayControlToken!,
        dailyLimit: input.dailyLimit!, minuteLimit: input.minuteLimit!, review: review ?? undefined }),
    };
  }
  const hasActiveWaiter = (entry: PendingProbe): boolean => {
    const current = Date.now();
    return [...entry.waiters.values()].some((waiter) => current < waiter.deadlineAtMs && !waiter.signal?.aborted);
  };

  function join(model: string, entry: PendingProbe, call: FundedModelProbeCall, windowMs: number): Promise<FundedModelProbeResult> {
    const deadlineAtMs = Math.min(call.deadlineAtMs ?? Date.now() + windowMs,
      Date.now() + windowMs);
    if (!Number.isFinite(deadlineAtMs) || deadlineAtMs <= Date.now() || call.signal?.aborted
      || entry.waiters.size >= MAX_WAITERS_PER_MODEL) return Promise.resolve(unavailable());
    const token = Symbol("funded-model-waiter");
    entry.waiters.set(token, { deadlineAtMs, signal: call.signal });
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: FundedModelProbeResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        call.signal?.removeEventListener("abort", onAbort);
        entry.waiters.delete(token);
        if (/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(call.receiptId ?? "")) {
          console.info(JSON.stringify({ event: "funded_readiness_join", receiptId: call.receiptId!.toLowerCase(),
            ...(entry.probeId ? { probeId: entry.probeId } : {}),
            modelId: model.startsWith("aws_bedrock:") ? model.slice("aws_bedrock:".length)
              : ordinaryModels.has(model) ? model : JEV_MODEL_ID,
            ready: result.ready }));
        }
        if (entry.waiters.size === 0 && inFlight.get(model) === entry) {
          inFlight.delete(model);
          entry.controller.abort();
        }
        resolve(result);
      };
      const onAbort = () => finish(unavailable());
      const timer = setTimeout(onAbort, Math.max(0, deadlineAtMs - Date.now()));
      call.signal?.addEventListener("abort", onAbort, { once: true });
      if (call.signal?.aborted) onAbort();
      void entry.promise.then(finish, (error: unknown) => {
        console.warn("[funded-ai] Model probe failed:", error instanceof Error ? error.name : typeof error);
        finish(unavailable());
      });
    });
  }
  return {
    async invalidateAfterUpstreamFailure(modelId, version, observedAt) {
      if (!enabled || !reviewed || !ordinaryModels.has(modelId)) return;
      const observedMs = observedAt.getTime();
      const currentMs = now().getTime();
      if (!Number.isSafeInteger(observedMs) || observedMs < currentMs - REVIEWED_FUNDED_HEALTH_TTL_MS
        || observedMs > currentMs + 5_000) return;
      const signal = AbortSignal.timeout(1_500);
      const identity = await readProbeIdentity(modelId, signal);
      if (identity?.version === version) {
        await shared.invalidate(identity.key, Math.min(observedMs, currentMs), signal);
      }
    },
    async readCached(modelId, call = {}) {
      const requestedBedrock = call.upstream === "aws_bedrock";
      const bedrock = requestedBedrock && bedrockModels.has(modelId);
      if (!enabled || (requestedBedrock
        ? !bedrock
        : !ordinaryModels.has(modelId))) return unavailable();
      const deadline = Math.min(call.deadlineAtMs ?? Date.now() + 1500, Date.now() + 1500);
      if (deadline <= Date.now() || call.signal?.aborted) return unavailable();
      const signal = AbortSignal.any([...(call.signal ? [call.signal] : []), AbortSignal.timeout(deadline - Date.now())]);
      try {
        const identity = await readProbeIdentity(modelId, signal, call.upstream);
        return identity ? await shared.readCached(identity.key, signal, unavailable) : unavailable();
      } catch (error: unknown) {
        console.warn("[funded-ai] Cached pricing review unavailable:", error instanceof Error ? error.name : typeof error);
        return unavailable();
      }
    },
    async probe(modelId, call = {}) {
      const runtime = modelId === JEV_MODEL_ID ? JevProbeRuntimeSchema.safeParse(call.runtime).data : undefined;
      const requestedBedrock = call.upstream === "aws_bedrock";
      const bedrock = requestedBedrock && bedrockModels.has(modelId);
      if (!enabled || (modelId === JEV_MODEL_ID ? !runtime || !input.credentials
        : requestedBedrock ? !bedrock : !ordinaryModels.has(modelId))) return unavailable();
      if (call.signal?.aborted || (call.deadlineAtMs !== undefined && call.deadlineAtMs <= Date.now())) return unavailable();
      const model = runtime ? JSON.stringify([JEV_MODEL_ID, runtime.identity.ownerId, runtime.identity.machineId,
        runtime.identity.runtimeSlot, runtime.globalRevision, runtime.runtimeRevision])
        : bedrock ? `aws_bedrock:${modelId}` : modelId;
      const windowMs = runtime ? FUNDED_AI_READINESS_TIMEOUTS.jevRouteMs : FUNDED_AI_READINESS_TIMEOUTS.platformRouteMs;
      const cached = runtime ? cache.get(model) : undefined;
      if (cached && Date.parse(cached.staleAfter) > now().getTime()) return cached;
      const pending = inFlight.get(model);
      if (pending) return join(model, pending, call, windowMs);
      if (inFlight.size >= MAX_KEYS) return unavailable();
      const entry: PendingProbe = {
        controller: new AbortController(), waiters: new Map(), promise: undefined as unknown as Promise<FundedModelProbeResult>,
      };
      inFlight.set(model, entry);
      entry.promise = (async (): Promise<FundedModelProbeResult> => {
        const identity = runtime ? undefined : await readProbeIdentity(modelId, entry.controller.signal, call.upstream);
        if (identity === null) return unavailable();
        const reviewedExpiry = identity?.expiry ?? Number.POSITIVE_INFINITY;
        const performProbe = async (attempt?: SharedProbeAttempt): Promise<FundedModelProbeResult> => {
          if (reviewedExpiry <= now().getTime()) return unavailable();
          const admitted = await (input.reserveProbe ?? reserveFundedModelProbe)({ db: input.db,
            dailyLimit: input.dailyLimit!, minuteLimit: input.minuteLimit!, deadlineMs: input.budgetDeadlineMs,
            ...(attempt?.expedited ? { expedited: true } : {}) });
          if (entry.controller.signal.aborted || !hasActiveWaiter(entry)) return unavailable();
          if (!admitted) {
            const result = unavailable();
            if (runtime) remember(model, result);
            return result;
          }
          let priceValidThrough: string | undefined;
          let bedrockRouteFingerprint: string | undefined;
          const probeId = runtime ? undefined : randomUUID();
          try {
            if (runtime) {
              const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(FUNDED_AI_READINESS_TIMEOUTS.jevProbeMs)]);
              priceValidThrough = await probeOwnerFundedJev({ runtime, credentials: input.credentials!, relayBase: base!,
                relayControlToken: input.relayControlToken!, signal,
                fetchFn: input.fetchFn ?? fetch, readReady: async response => (await readReadyEvidence(response, signal))?.priceValidThrough });
            } else {
              const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(FUNDED_AI_READINESS_TIMEOUTS.relayProbeMs)]);
              if (reviewedExpiry <= now().getTime()) return unavailable();
              attempt?.recordDispatch();
              entry.probeId = probeId;
              const url = new URL(`/ready?model=${encodeURIComponent(modelId)}${call.upstream ? `&upstream=${call.upstream}` : ""}`, probeOrigin(call.upstream));
              console.info(JSON.stringify({ event: "funded_readiness_dispatch", probeId, modelId,
                ...(call.upstream ? { upstream: call.upstream } : {}) }));
              const response = await (input.fetchFn ?? fetch)(url.toString(), {
                headers: { authorization: `Bearer ${input.relayControlToken}`, "x-matrix-readiness-probe-id": probeId! },
                redirect: "error", signal,
              });
              const evidence = await readReadyEvidence(response, signal);
              bedrockRouteFingerprint = call.upstream === "aws_bedrock" ? evidence?.bedrockRouteFingerprint : undefined;
              if (call.upstream !== "aws_bedrock" || bedrockRouteFingerprint) {
                priceValidThrough = evidence?.priceValidThrough;
              }
              console.info(JSON.stringify({ event: "funded_readiness_receipt", probeId, modelId,
                ...(call.upstream ? { upstream: call.upstream } : {}),
                relayStatus: response.status, pricedReady: priceValidThrough !== undefined }));
            }
          } catch (error) {
            const errorName = error instanceof Error && ["TimeoutError", "AbortError", "SyntaxError"].includes(error.name) ? error.name : "UnknownError";
            console.warn("[funded-ai] Model probe unavailable:", errorName);
            if (probeId) console.info(JSON.stringify({ event: "funded_readiness_receipt", probeId, modelId,
              ...(call.upstream ? { upstream: call.upstream } : {}),
              outcome: errorName === "TimeoutError" ? "timeout" : errorName === "AbortError" ? "aborted" : "unavailable" }));
          }
          const checked = now().getTime();
          if (entry.controller.signal.aborted || !hasActiveWaiter(entry)) return unavailable();
          const priceExpiry = Math.min(Date.parse(priceValidThrough ?? ""), reviewedExpiry);
          const ready = Number.isFinite(priceExpiry) && priceExpiry > checked;
          const healthTtl = runtime ? POSITIVE_TTL_MS : reviewed ? REVIEWED_FUNDED_HEALTH_TTL_MS : SHARED_FUNDED_HEALTH_TTL_MS;
          const result = { ready, ...(ready ? { priceValidThrough: new Date(priceExpiry).toISOString() } : {}),
            ...(ready && bedrockRouteFingerprint ? { bedrockRouteFingerprint } : {}),
            checkedAt: new Date(checked).toISOString(),
            staleAfter: new Date(ready ? Math.min(checked + healthTtl, priceExpiry)
              : checked + NEGATIVE_TTL_MS).toISOString() };
          if (runtime) remember(model, result);
          return result;
        };
        return identity
          ? shared.probe(identity.key, entry.controller.signal, performProbe, unavailable)
          : performProbe();
      })().finally(() => { if (inFlight.get(model) === entry) inFlight.delete(model); });
      return join(model, entry, call, windowMs);
    },
  };
}
