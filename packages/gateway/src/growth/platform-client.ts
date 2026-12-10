import {
  RunSharePublishedSchema,
  RunShareLinksSchema,
  type RunShareLinks,
  type RunSharePublished,
  type RunShareSnapshot,
  CreditStateSchema,
  type CreditState,
  RuntimeGrowthStateSchema,
  type RuntimeGrowthState,
  MilestoneReportResponseSchema,
  OwnerMilestonesSchema,
  type MilestoneReport,
  type MilestoneReportResponse,
  type OwnerMilestone,
} from '@matrix-os/contracts/growth';

/**
 * Gateway → platform growth calls (spec 2793 §8, §10): runtime bearer (the
 * funded AI runtime verification token), 5 s timeout, bounded response,
 * contract-parsed. Errors carry no platform detail.
 */
export interface GrowthPlatformClient {
  reportMilestone(report: MilestoneReport): Promise<MilestoneReportResponse>;
  listOwnerMilestones?(): Promise<OwnerMilestone[]>;
  /** The owner's plan and activation (81.4 eligibility). Optional for older fakes. */
  runtimeState?(): Promise<RuntimeGrowthState>;
  /** 81.8 credit state. Optional for older fakes. */
  creditState?(): Promise<CreditState>;
  /** C1: store a reviewed snapshot on the platform; optional for older fakes. */
  storeRunShare?(input: { snapshot: RunShareSnapshot; showName: boolean }): Promise<RunSharePublished>;
  listRunShares?(signal?: AbortSignal): Promise<RunShareLinks>;
  revokeRunShare?(id: string): Promise<boolean>;
}

export class GrowthPlatformError extends Error {
  constructor(readonly kind: 'unavailable' | 'refused' | 'invalid_response', readonly status = 0) {
    super(kind);
    this.name = 'GrowthPlatformError';
  }
}

export const GROWTH_PLATFORM_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 16 * 1024;
const MAX_RUN_SHARE_LIST_BYTES = 64 * 1024;
const HANDLE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TOKEN = /^[A-Za-z0-9._~+/=-]{32,512}$/;

/** Cancels the response as soon as it would pass the operation's byte limit. */
async function readBoundedText(response: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new GrowthPlatformError('invalid_response');
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error: unknown) {
    void error;
    throw new GrowthPlatformError('invalid_response');
  }
}

export function loadGrowthPlatformClient(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch): GrowthPlatformClient | undefined {
  const origin = env.PLATFORM_INTERNAL_URL;
  const handle = env.MATRIX_HANDLE;
  const token = env.MATRIX_GROWTH_RUNTIME_TOKEN ?? env.MATRIX_FUNDED_AI_RUNTIME_TOKEN;
  if (!origin || !handle || !token || !HANDLE.test(handle) || !TOKEN.test(token)) return undefined;
  let base: URL;
  try {
    base = new URL(`/internal/growth/runtimes/${encodeURIComponent(handle)}/`, origin);
  } catch (error: unknown) {
    void error;
    return undefined;
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') return undefined;
  const slot = env.MATRIX_RUNTIME_SLOT;
  const runtimeSlot = slot && /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(slot) ? slot : undefined;
  return createGrowthPlatformClient({ base: base.toString(), token, fetchImpl, ...(runtimeSlot ? { runtimeSlot } : {}) });
}

export function createGrowthPlatformClient(input: { base: string; token: string; fetchImpl?: typeof fetch; runtimeSlot?: string }): GrowthPlatformClient {
  const doFetch = input.fetchImpl ?? fetch;
  /** Every runtime route names this computer's slot, so a second runtime is checked against its own token. */
  const url = (path: string): URL => {
    const target = new URL(path, input.base);
    if (input.runtimeSlot) target.searchParams.set('runtimeSlot', input.runtimeSlot);
    return target;
  };
  async function readJson(response: Response, maxBytes?: number): Promise<unknown> {
    const text = await readBoundedText(response, maxBytes);
    try { return JSON.parse(text); } catch (error: unknown) {
      void error;
      throw new GrowthPlatformError('invalid_response');
    }
  }
  async function getJson(path: string, signal?: AbortSignal, maxBytes?: number): Promise<unknown> {
    let response: Response;
    const timeout = AbortSignal.timeout(GROWTH_PLATFORM_TIMEOUT_MS);
    try {
      response = await doFetch(url(path), {
        headers: { authorization: `Bearer ${input.token}`, accept: 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error: unknown) {
      void error;
      throw new GrowthPlatformError('unavailable');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new GrowthPlatformError(response.status >= 500 || response.status === 429 ? 'unavailable' : 'refused', response.status);
    }
    return readJson(response, maxBytes);
  }
  async function send(method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<Response> {
    try {
      return await doFetch(url(path), {
        method,
        headers: { authorization: `Bearer ${input.token}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(GROWTH_PLATFORM_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      void error;
      throw new GrowthPlatformError('unavailable');
    }
  }
  return {
    async storeRunShare(share) {
      const response = await send('POST', 'run-shares', share);
      if (!response.ok) {
        await response.body?.cancel();
        throw new GrowthPlatformError(response.status >= 500 || response.status === 429 ? 'unavailable' : 'refused', response.status);
      }
      const parsed = RunSharePublishedSchema.safeParse(await readJson(response));
      if (!parsed.success) throw new GrowthPlatformError('invalid_response');
      return parsed.data;
    },
    async listRunShares(signal) {
      const parsed = RunShareLinksSchema.safeParse(await getJson('run-shares', signal, MAX_RUN_SHARE_LIST_BYTES));
      if (!parsed.success) throw new GrowthPlatformError('invalid_response');
      return parsed.data;
    },
    async revokeRunShare(id) {
      const response = await send('DELETE', `run-shares/${encodeURIComponent(id)}`);
      await response.body?.cancel();
      if (response.status === 404) return false;
      if (!response.ok) throw new GrowthPlatformError(response.status >= 500 ? 'unavailable' : 'refused', response.status);
      return true;
    },
    async creditState() {
      const parsed = CreditStateSchema.safeParse(await getJson('credit'));
      if (!parsed.success) throw new GrowthPlatformError('invalid_response');
      return parsed.data;
    },
    async runtimeState() {
      let response: Response;
      try {
        response = await doFetch(url('state'), {
          headers: { authorization: `Bearer ${input.token}`, accept: 'application/json' },
          signal: AbortSignal.timeout(GROWTH_PLATFORM_TIMEOUT_MS),
        });
      } catch (error: unknown) {
        void error;
        throw new GrowthPlatformError('unavailable');
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new GrowthPlatformError(response.status >= 500 || response.status === 429 ? 'unavailable' : 'refused', response.status);
      }
      const parsed = RuntimeGrowthStateSchema.safeParse(await readJson(response));
      if (!parsed.success) throw new GrowthPlatformError('invalid_response');
      return parsed.data;
    },
    async reportMilestone(report) {
      const response = await send('POST', 'milestones', report);
      if (!response.ok) {
        await response.body?.cancel();
        throw new GrowthPlatformError(response.status >= 500 || response.status === 429 ? 'unavailable' : 'refused', response.status);
      }
      const parsed = MilestoneReportResponseSchema.safeParse(await readJson(response));
      if (!parsed.success) throw new GrowthPlatformError('invalid_response');
      return parsed.data;
    },
    async listOwnerMilestones() {
      const parsed = OwnerMilestonesSchema.safeParse(await getJson('milestones'));
      if (!parsed.success) throw new GrowthPlatformError('invalid_response');
      return parsed.data.milestones;
    },
  };
}
