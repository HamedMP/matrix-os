import {
  FreeCapacitySchema,
  GrowthErrorCodeSchema,
  HoldClaimResponseSchema,
  CelebrationResponseSchema,
  MilestoneListSchema,
  FirstRunStateSchema,
  FirstRunStartResponseSchema,
  CreditStateSchema,
  RunSharePreviewSchema,
  RunSharePublishedSchema,
  ReferralSummarySchema,
  ReferralAttachResponseSchema,
  HoldViewSchema,
  MyWaitlistSchema,
  WaitlistEntrySchema,
  type FreeCapacity,
  type GrowthErrorCode,
  type HoldClaimRequest,
  type HoldClaimResponse,
  type HoldView,
  type CelebrationResponse,
  type MilestoneList,
  type FirstRunHarness,
  type FirstRunStartResponse,
  type FirstRunState,
  type CreditState,
  type RunSharePreview,
  type RunSharePublished,
  type RunSharePublishRequest,
  type ReferralSummary,
  type ReferralAttachResponse,
  type MyWaitlist,
  type WaitlistEntry,
  type WaitlistJoinRequest,
} from "@matrix-os/contracts/growth";

/**
 * swarm-stub: `client.growth` from WS-2 (`packages/client/src/growth/**`).
 * Until WS-2's `@matrix-os/client` lands with platform transport, surfaces
 * build this fetch-based client. Every response is parsed with its contract,
 * errors become a stable `GrowthErrorCode`, and every call has a timeout.
 */

export class GrowthClientError extends Error {
  constructor(readonly code: GrowthErrorCode) {
    super(code);
    this.name = "GrowthClientError";
  }
}

export interface GrowthClient {
  getFreeCapacity(input?: { region?: string }): Promise<FreeCapacity>;
  joinWaitlist(input: WaitlistJoinRequest): Promise<WaitlistEntry>;
  getMyWaitlist(): Promise<MyWaitlist>;
  leaveWaitlist(input: { region: string }): Promise<void>;
  getHold(input: { token: string }): Promise<HoldView>;
  claimHold(input: HoldClaimRequest): Promise<HoldClaimResponse>;
  getReferral(): Promise<ReferralSummary>;
  attachReferral(input: { code: string }): Promise<ReferralAttachResponse>;
}

/** Calls served by the owner's computer (gateway, same origin as the shell). */
export interface GatewayGrowthClient {
  getCelebration(): Promise<CelebrationResponse>;
  acknowledgeCelebration(): Promise<void>;
  listMilestones(): Promise<MilestoneList>;
  getFirstRun(): Promise<FirstRunState>;
  dismissFirstRun(): Promise<void>;
  reopenFirstRun(): Promise<void>;
  startFirstRun(input: { harness: FirstRunHarness }): Promise<FirstRunStartResponse>;
  getCreditState(): Promise<CreditState>;
  previewRunShare(input: { runRef: string }): Promise<RunSharePreview>;
  publishRunShare(input: { runRef: string } & RunSharePublishRequest): Promise<RunSharePublished>;
  revokeRunShare(input: { id: string }): Promise<void>;
}

export interface GrowthClientOptions {
  /** Platform origin; empty for same-origin. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Bearer for non-cookie surfaces (Electron, CLI); omitted for same-origin cookie sessions. */
  getToken?: () => Promise<string | null>;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

async function errorCode(response: Response): Promise<GrowthErrorCode> {
  try {
    const body = (await response.json()) as { code?: unknown };
    const parsed = GrowthErrorCodeSchema.safeParse(body?.code);
    return parsed.success ? parsed.data : "unavailable";
  } catch (error: unknown) {
    void error;
    return "unavailable";
  }
}

export function createGatewayGrowthClient(options: GrowthClientOptions = {}): GatewayGrowthClient {
  const client = createGrowthClient(options) as GrowthClient & GatewayGrowthClient;
  return {
    getCelebration: client.getCelebration, acknowledgeCelebration: client.acknowledgeCelebration, listMilestones: client.listMilestones,
    getFirstRun: client.getFirstRun, dismissFirstRun: client.dismissFirstRun, reopenFirstRun: client.reopenFirstRun,
    startFirstRun: client.startFirstRun, getCreditState: client.getCreditState,
    previewRunShare: client.previewRunShare, publishRunShare: client.publishRunShare, revokeRunShare: client.revokeRunShare,
  };
}

export function createGrowthClient(options: GrowthClientOptions = {}): GrowthClient {
  const doFetch: typeof fetch = options.fetchImpl ?? fetch;
  const base = options.baseUrl ?? "";

  async function request(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const token = options.getToken ? await options.getToken() : null;
    if (token) headers.authorization = `Bearer ${token}`;
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        method: init.method ?? "GET",
        headers,
        credentials: "same-origin",
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      void error;
      throw new GrowthClientError("unavailable");
    }
    if (!response.ok) throw new GrowthClientError(await errorCode(response));
    return response;
  }

  async function parsed<T>(response: Response, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }): Promise<T> {
    let json: unknown;
    try { json = await response.json(); } catch (error: unknown) {
      void error;
      throw new GrowthClientError("unavailable");
    }
    const result = schema.safeParse(json);
    if (!result.success) throw new GrowthClientError("unavailable");
    return result.data;
  }

  const api: GrowthClient & GatewayGrowthClient = {
    async getFreeCapacity(input = {}) {
      const query = input.region ? `?region=${encodeURIComponent(input.region)}` : "";
      return parsed(await request(`/api/growth/free-capacity${query}`), FreeCapacitySchema);
    },
    async joinWaitlist(input) {
      return parsed(await request("/api/growth/waitlist", { method: "POST", body: input }), WaitlistEntrySchema);
    },
    async getMyWaitlist() {
      return parsed(await request("/api/growth/waitlist/me"), MyWaitlistSchema);
    },
    async getHold(input) {
      return parsed(await request(`/api/growth/waitlist/claim/${encodeURIComponent(input.token)}`), HoldViewSchema);
    },
    async claimHold(input) {
      return parsed(await request("/api/growth/waitlist/claim", { method: "POST", body: input }), HoldClaimResponseSchema);
    },
    async getCelebration() {
      return parsed(await request("/api/growth/celebration"), CelebrationResponseSchema);
    },
    async acknowledgeCelebration() {
      await request("/api/growth/celebration/ack", { method: "POST", body: {} });
    },
    async listMilestones() {
      return parsed(await request("/api/growth/milestones"), MilestoneListSchema);
    },
    async previewRunShare(input) {
      return parsed(await request(`/api/agent-runs/${encodeURIComponent(input.runRef)}/share`, { method: "POST", body: {} }), RunSharePreviewSchema);
    },
    async publishRunShare({ runRef, ...body }) {
      return parsed(await request(`/api/agent-runs/${encodeURIComponent(runRef)}/share/publish`, { method: "POST", body }), RunSharePublishedSchema);
    },
    async revokeRunShare(input) {
      await request(`/api/run-shares/${encodeURIComponent(input.id)}`, { method: "DELETE" });
    },
    async getReferral() {
      return parsed(await request("/api/growth/referral"), ReferralSummarySchema);
    },
    async attachReferral(input) {
      return parsed(await request("/api/growth/referral/attach", { method: "POST", body: input }), ReferralAttachResponseSchema);
    },
    async getCreditState() {
      return parsed(await request("/api/growth/credit-state"), CreditStateSchema);
    },
    async getFirstRun() {
      return parsed(await request("/api/growth/first-run"), FirstRunStateSchema);
    },
    async dismissFirstRun() {
      await request("/api/growth/first-run/dismiss", { method: "POST", body: {} });
    },
    async reopenFirstRun() {
      await request("/api/growth/first-run/reopen", { method: "POST", body: {} });
    },
    async startFirstRun(input) {
      return parsed(await request("/api/growth/first-run/start", { method: "POST", body: input }), FirstRunStartResponseSchema);
    },
    async leaveWaitlist(input) {
      await request(`/api/growth/waitlist/me?region=${encodeURIComponent(input.region)}`, { method: "DELETE" });
    },
  };
  return api;
}
