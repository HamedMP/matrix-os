import {
  ChatDefaultsSchema,
  ProviderSettingsMutationResponseSchema,
  ProviderSettingsSnapshotSchema,
  type ChatDefaults,
  type ProviderSettingsMutation,
  type ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import {
  AccountPoolSchema,
  BudgetsSchema,
  PoolCandidateSchema,
  type AccountPool,
  type Budgets,
  type BudgetsUpdate,
  type AccountPoolUpdate,
  type PoolCandidate,
  type PoolHarness,
} from "@matrix-os/contracts/ai-accounts";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import { recordNoSignIn } from "./no-sign-in";

/**
 * Settings talks to the selected computer's gateway through this origin (the dev server or
 * studio:// forwards /api to the door). @matrix-os/client has no provider-settings namespace yet,
 * so these are typed fetches with Zod at the boundary and timeouts on every call.
 */

export class SettingsRequestError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`settings request failed (${status} ${code})`);
    this.name = "SettingsRequestError";
  }
}

const ErrorBody = z.object({ error: z.union([z.string().max(80), z.object({ code: z.string().max(80) }).passthrough()]) }).passthrough();

export async function request<T>(path: string, schema: z.ZodType<T>, init: { method?: string; body?: unknown; timeoutMs?: number; headers?: Record<string, string> } = {}): Promise<T> {
  const token = await currentBearer();
  const response = await fetch(path, {
    method: init.method ?? "GET",
    headers: { ...init.headers, authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
  });
  const json: unknown = await response.json().catch((error: unknown) => {
    console.warn("[settings] non-JSON response", path, response.status, error instanceof Error ? error.name : typeof error);
    return null;
  });
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(json);
    const code = parsed.success ? (typeof parsed.data.error === "string" ? parsed.data.error : parsed.data.error.code) : "unavailable";
    throw new SettingsRequestError(response.status, code);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    console.error("[settings] unexpected response shape", path, parsed.error.issues.slice(0, 3));
    throw new SettingsRequestError(response.status, "invalid_response");
  }
  return parsed.data;
}

const SNAPSHOT_QUERY = "includeAllowanceWindows=true&includeCapabilities=true&includeAccountDetails=true&includeClaudeAccountDetails=true&includeFundingState=true";

const OBSERVATION_STATES = new Set(["present_unverified", "absent", "unknown"]);

/**
 * Contract drift (reported in studio-next-gaps.md): newer gateways send observation states this
 * branch's contract doesn't list yet (e.g. "not_required"). Read them as "unknown" so one new enum
 * value never blanks the whole Accounts page; everything else stays strictly validated.
 */
export function tolerateSnapshot(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const sources = (value as { accessSources?: unknown }).accessSources;
  if (!Array.isArray(sources)) return value;
  recordNoSignIn(sources.flatMap((source: unknown) => {
    const record = source && typeof source === "object" ? source as { id?: unknown; localObservation?: { state?: unknown } } : null;
    return record && typeof record.id === "string" && record.localObservation?.state === "not_required" ? [record.id] : [];
  }));
  return {
    ...value,
    accessSources: sources.map((source: unknown) => {
      const observation = source && typeof source === "object" ? (source as { localObservation?: { state?: unknown } }).localObservation : undefined;
      if (!observation || typeof observation !== "object" || OBSERVATION_STATES.has(observation.state as string)) return source;
      return { ...(source as object), localObservation: { ...observation, state: "unknown" } };
    }),
  };
}
const TolerantSnapshot = z.preprocess(tolerateSnapshot, ProviderSettingsSnapshotSchema) as unknown as z.ZodType<ProviderSettingsSnapshot>;
const TolerantMutationResponse = z.preprocess(
  (value: unknown) => (value && typeof value === "object" && "snapshot" in value ? { ...value, snapshot: tolerateSnapshot((value as { snapshot: unknown }).snapshot) } : value),
  ProviderSettingsMutationResponseSchema,
) as unknown as typeof ProviderSettingsMutationResponseSchema;

/** V3 snapshot with allowance windows. A cold call can take a while (native usage probes), so 45 s. */
export function fetchProviderSettings(refresh = false, runtime = "primary"): Promise<ProviderSettingsSnapshot> {
  return request(`/api/ai/provider-settings?${SNAPSHOT_QUERY}${refresh ? "&refresh=true" : ""}${runtimeParam(runtime)}`, TolerantSnapshot, { timeoutMs: 45_000 });
}

export type MutationInput = ProviderSettingsMutation extends infer M ? M extends unknown ? Omit<M, "expectedRevision" | "idempotencyKey"> : never : never;

/** One revision-checked provider mutation; returns the new snapshot (and a login attempt when there is one). */
export function mutateProviderSettings(snapshot: ProviderSettingsSnapshot, mutation: MutationInput, runtime = "primary") {
  const body = { ...mutation, expectedRevision: snapshot.revision, idempotencyKey: `studio-${crypto.randomUUID()}` };
  return request(`/api/ai/provider-settings/actions?includeCapabilities=true&includeFundingState=true${runtimeParam(runtime)}`, TolerantMutationResponse, { method: "POST", body, timeoutMs: 30_000 });
}

/** `&runtime=<slot>` routes the call to that computer's gateway through the door; the Main computer needs none. */
export function runtimeParam(runtime: string): string {
  if (runtime === "primary") return "";
  if (!/^[a-z0-9-]{1,64}$/.test(runtime)) throw new SettingsRequestError(400, "invalid_request");
  return `&runtime=${runtime}`;
}

export function fetchPool(harness: PoolHarness): Promise<AccountPool> {
  return request(`/api/ai/accounts/pool?harness=${harness}`, AccountPoolSchema);
}

export function savePool(update: AccountPoolUpdate): Promise<AccountPool> {
  return request(`/api/ai/accounts/pool`, AccountPoolSchema, { method: "PUT", body: update });
}

const Candidates = z.object({ candidates: z.array(PoolCandidateSchema).max(64) });
export async function fetchPoolCandidates(harness: PoolHarness): Promise<PoolCandidate[]> {
  return (await request(`/api/ai/accounts/pool/candidates?harness=${harness}`, Candidates)).candidates;
}

function timeZone(): string {
  return encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
}

/** 11.3 Budgets & forecast: caps, month-to-date spend and the forecast (`GET /api/ai/budgets`). */
export function fetchBudgets(): Promise<Budgets> {
  return request(`/api/ai/budgets?timeZone=${timeZone()}`, BudgetsSchema, { timeoutMs: 30_000 });
}

/** Revision-checked replace of every cap; a 409 means another window saved first. */
export function saveBudgets(update: BudgetsUpdate): Promise<Budgets> {
  return request(`/api/ai/budgets?timeZone=${timeZone()}`, BudgetsSchema, { method: "PUT", body: update, timeoutMs: 30_000 });
}

export function fetchChatDefaults(): Promise<ChatDefaults> {
  return request(`/api/chat/defaults`, ChatDefaultsSchema);
}

/** `PUT /api/chat/defaults/new-chat`: revision-checked; the gateway refuses a route the Chat catalog doesn't offer. */
export function saveNewChatDefault(baseRevision: number, selection: { instanceId: string; model: string } | null): Promise<ChatDefaults> {
  return request(`/api/chat/defaults/new-chat`, ChatDefaultsSchema, { method: "PUT", body: { baseRevision, selection } });
}
