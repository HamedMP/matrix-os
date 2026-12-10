import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/v4';
import type { FundedAiRequestClassSchema } from '@matrix-os/contracts';
import type { GoogleCollectionClientDependencies } from './collection-client.js';
import type { GoogleInferenceIdentity } from './inference-policy.js';
import { GoogleInferenceIdentitySchema, GoogleRouteAccessSourceIdSchema, type GoogleRouteAccessSourceId } from './profile-resolution.js';

/** The binding shape the collection client needs; a Pi broker binding satisfies it too. */
export interface GoogleChatRunBinding {
  ownerId: string; chatId: string; runId: string;
  runtimeHandle: string; executionGeneration: string;
  accessSourceId: GoogleRouteAccessSourceId;
  route: { api: GoogleInferenceIdentity['api']; modelId: string };
  requestClass?: z.infer<typeof FundedAiRequestClassSchema>;
}
/** The collection client's consent notice plus the display label of the selected account. */
export type ChatGmailConsentRequest = Parameters<GoogleCollectionClientDependencies['requestConsent']>[0] & { accountLabel?: string };
export interface ChatRunRouteInput {
  ownerId: string; chatId: string; runId: string;
  /** Chat provider instance, used to leave the current route out of switch offers. */
  instanceId?: string;
  accessSourceId: GoogleRouteAccessSourceId;
  /** Launch facts attested by the harness adapter. External harnesses must name themselves. */
  identity: GoogleInferenceIdentity;
  /** Safe owner-facing name of the route, e.g. "Claude Opus 4.5 · Claude subscription". */
  routeLabel: string;
  /** Shows the owner consent card in this chat and resolves with the platform approval proof. */
  requestConsent(notice: ChatGmailConsentRequest, signal: AbortSignal): Promise<boolean | { platformApprovalProof: string }>;
  /** Runs after authorization and before any Gmail data is released (e.g. a deletion-safe session record). */
  beforeRelease?: () => Promise<void>;
  /** Re-reads current launch facts before each collection; a change denies. */
  reattest?: (signal: AbortSignal) => Promise<GoogleInferenceIdentity | null>;
}
export interface ChatRunRouteEntry extends Omit<ChatRunRouteInput, 'identity'> {
  identity: GoogleInferenceIdentity; binding: GoogleChatRunBinding;
  lifetime: AbortController; declined: BoundedDeclines;
}
const Input = z.object({
  ownerId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,159}$/),
  chatId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/),
  runId: z.string().regex(/^run_[A-Za-z0-9_-]{1,128}$/),
  accessSourceId: GoogleRouteAccessSourceIdSchema,
  routeLabel: z.string().min(1).max(160).refine(value => !/[\u0000-\u001f\u007f-\u009f]/.test(value)),
});
const MAX_DECLINED_ACCOUNTS = 16;
/** Accounts the owner declined in one run. Capped; at capacity it refuses new entries and reports
 * `full`, so the gate stops prompting instead of forgetting an earlier decline. Dropped with the run. */
interface BoundedDeclines { has(account: string): boolean; add(account: string): void; readonly full: boolean; readonly size: number }
function boundedDeclines(): BoundedDeclines {
  const accounts = new Set<string>(); // max MAX_DECLINED_ACCOUNTS; never evicts
  return { has: account => accounts.has(account), add: account => { if (accounts.size < MAX_DECLINED_ACCOUNTS) accounts.add(account); },
    get full() { return accounts.size >= MAX_DECLINED_ACCOUNTS; }, get size() { return accounts.size; } };
}
const ExternalIdentity = GoogleInferenceIdentitySchema.refine(value => Boolean(value.harnessId) && !value.managed, 'External harness identity required');

/** Per-run attested chat routes for Gmail processing. Bounded (LRU by registration),
 * removed when the run ends, and cleared on shutdown. Models never write here. */
export function createChatRunRouteRegistry(options: { maxRuns?: number } = {}) {
  const maxRuns = options.maxRuns ?? 256;
  const entries = new Map<string, ChatRunRouteEntry>(); // key: runId
  function remove(runId: string, entry: ChatRunRouteEntry) {
    if (entries.get(runId) !== entry) return;
    entries.delete(runId); entry.lifetime.abort();
  }
  function current(binding: Pick<GoogleChatRunBinding, 'runId' | 'runtimeHandle' | 'executionGeneration'>): ChatRunRouteEntry | null {
    const entry = entries.get(binding.runId);
    return entry && !entry.lifetime.signal.aborted && entry.binding.runtimeHandle === binding.runtimeHandle
      && entry.binding.executionGeneration === binding.executionGeneration ? entry : null;
  }
  return {
    register(input: ChatRunRouteInput, runLifetime: AbortSignal): () => void {
      const parsed = Input.parse(input);
      const identity = ExternalIdentity.parse(input.identity) as GoogleInferenceIdentity;
      if (typeof input.requestConsent !== 'function' || runLifetime.aborted) throw new Error('Chat route registration unavailable');
      const previous = entries.get(parsed.runId); if (previous) remove(parsed.runId, previous);
      while (entries.size >= maxRuns) { const [oldest, entry] = entries.entries().next().value!; remove(oldest, entry); }
      const lifetime = new AbortController();
      const binding: GoogleChatRunBinding = { ownerId: parsed.ownerId, chatId: parsed.chatId, runId: parsed.runId,
        runtimeHandle: `runtime_${randomBytes(16).toString('hex')}`, executionGeneration: '1', accessSourceId: parsed.accessSourceId,
        route: { api: identity.api, modelId: identity.modelId } };
      const entry: ChatRunRouteEntry = { ...input, ...parsed, identity, binding, lifetime, declined: boundedDeclines() };
      entries.set(parsed.runId, entry);
      const end = () => remove(parsed.runId, entry);
      runLifetime.addEventListener('abort', end, { once: true });
      lifetime.signal.addEventListener('abort', () => runLifetime.removeEventListener('abort', end), { once: true });
      return end;
    },
    lookup(ownerId: string, runId: string): { binding: GoogleChatRunBinding; entry: Readonly<ChatRunRouteEntry> } | null {
      const entry = entries.get(runId);
      return entry && entry.ownerId === ownerId && !entry.lifetime.signal.aborted ? { binding: structuredClone(entry.binding), entry } : null;
    },
    /** Collection-client compatible run lookup. */
    lookupRun(binding: Pick<GoogleChatRunBinding, 'runId' | 'runtimeHandle' | 'executionGeneration'>): GoogleChatRunBinding | null {
      const entry = current(binding); return entry ? structuredClone(entry.binding) : null;
    },
    inferenceSignal(binding: Pick<GoogleChatRunBinding, 'runId' | 'runtimeHandle' | 'executionGeneration'>): AbortSignal | null {
      return current(binding)?.lifetime.signal ?? null;
    },
    async resolveIdentity(binding: GoogleChatRunBinding, signal: AbortSignal): Promise<GoogleInferenceIdentity | null> {
      const entry = current(binding);
      if (!entry || signal.aborted) return null;
      const fresh = entry.reattest ? await entry.reattest(AbortSignal.any([signal, entry.lifetime.signal])) : entry.identity;
      return fresh && current(binding) === entry && isDeepStrictEqual(fresh, entry.identity) ? structuredClone(entry.identity) : null;
    },
    close() { for (const [runId, entry] of entries) remove(runId, entry); },
    get size() { return entries.size; },
  };
}
export type ChatRunRouteRegistry = ReturnType<typeof createChatRunRouteRegistry>;
