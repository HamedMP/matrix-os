import { GoogleCollectionClientError, type GoogleCollectionClientDependencies } from './collection-client.js';
import type { GoogleProcessingClaim } from './envelope.js';
import type { ChatRunRouteRegistry, GoogleChatRunBinding } from './chat-run-routes.js';

export interface GmailChatRouteAlternative { instanceId: string; label: string }
export type GmailChatOutcome =
  | { status: 'authorized'; claim: GoogleProcessingClaim }
  | { status: 'route_not_eligible'; routeLabel?: string; alternatives: GmailChatRouteAlternative[]; reason?: 'retention_unsupported' }
  | { status: 'consent_pending' }
  | { status: 'consent_declined' }
  | { status: 'unavailable' };
type PrepareCollection = (binding: GoogleChatRunBinding, googleAccountId: string, signal: AbortSignal,
  requestConsent: GoogleCollectionClientDependencies['requestConsent'], actionId: string) => Promise<GoogleProcessingClaim>;
const MAX_DECLINED = 16;
type Settled = { ok: true; claim: GoogleProcessingClaim } | { ok: false; error: unknown };

/** One server-owned entry point for Gmail reads from any chat harness. It never
 * selects or switches a route: it authorizes the run's own registered route,
 * asks the owner when consent is missing, and otherwise explains the refusal.
 * Owner consent can outlast a harness tool deadline, so a slow decision returns
 * `consent_pending` while the same prompt stays open for the run. */
export function createGmailChatProcessingGate(options: {
  routes: Pick<ChatRunRouteRegistry, 'lookup'>;
  prepareCollection: PrepareCollection;
  /** Routes with a reviewed profile the owner could start a new chat with. Best effort. */
  eligibleRoutes?: (ownerId: string, googleAccountId: string, signal: AbortSignal) => Promise<GmailChatRouteAlternative[]>;
  consentWaitMs?: number;
  /** Harness transcripts this runtime can purge. Uncovered harnesses are never eligible. Absent: all covered. */
  retentionCovered?: (harnessId: string | undefined) => boolean;
  /** Registers the harness transcript as a Gmail copy before any data is released. Required for external harnesses. */
  recordTranscript?: (input: { harnessId: string; chatId: string; sessionId: string; claim: GoogleProcessingClaim }) => Promise<void>;
}) {
  const waitMs = options.consentWaitMs ?? 15_000; // Plus the upstream call, stays inside the ~35 s harness tool deadline.
  const pending = new Map<string, Promise<Settled>>(); // key run+account; bounded by registered runs × accounts, removed on settle
  async function alternatives(ownerId: string, googleAccountId: string, signal: AbortSignal, currentInstanceId?: string): Promise<GmailChatRouteAlternative[]> {
    if (!options.eligibleRoutes) return [];
    try {
      return (await options.eligibleRoutes(ownerId, googleAccountId, AbortSignal.any([signal, AbortSignal.timeout(5_000)])))
        .filter(item => item.instanceId !== currentInstanceId).slice(0, 4);
    }
    catch (error: unknown) {
      console.warn('[google-data] Eligible chat routes unavailable', error instanceof Error ? error.name : 'UnknownError');
      return [];
    }
  }
  return {
    async prepare(input: { ownerId: string; runId: string; googleAccountId: string; accountLabel?: string; actionId: string; signal: AbortSignal }): Promise<GmailChatOutcome> {
      const found = options.routes.lookup(input.ownerId, input.runId);
      if (!found) return { status: 'route_not_eligible', alternatives: await alternatives(input.ownerId, input.googleAccountId.toLowerCase(), input.signal) };
      const { binding, entry } = found;
      if (options.retentionCovered && !options.retentionCovered(entry.identity.harnessId)) {
        return { status: 'route_not_eligible', routeLabel: entry.routeLabel, reason: 'retention_unsupported',
          alternatives: await alternatives(input.ownerId, input.googleAccountId.toLowerCase(), input.signal, entry.instanceId) };
      }
      const account = input.googleAccountId.toLowerCase();
      if (entry.declined.has(account)) return { status: 'consent_declined' };
      // Bounded per run: a run that has declined many accounts gets no further prompts.
      if (entry.declined.size >= MAX_DECLINED) return { status: 'consent_declined' };
      const key = `${binding.runId}\0${account}`;
      let job = pending.get(key);
      if (!job) {
        if (pending.size >= 1024) return { status: 'unavailable' };
        const requestConsent: GoogleCollectionClientDependencies['requestConsent'] = (notice, signal) =>
          entry.requestConsent({ ...notice, ...(input.accountLabel ? { accountLabel: input.accountLabel } : {}) }, signal);
        job = options.prepareCollection(binding, account, entry.lifetime.signal, requestConsent, input.actionId)
          .then(claim => ({ ok: true as const, claim }), (error: unknown) => ({ ok: false as const, error }))
          .then(settled => {
            if (!settled.ok && settled.error instanceof GoogleCollectionClientError && settled.error.reason === 'consent_declined'
              && entry.declined.size < MAX_DECLINED) entry.declined.add(account);
            return settled;
          })
          .finally(() => { if (pending.get(key) === job) pending.delete(key); });
        pending.set(key, job);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = await Promise.race([job,
        new Promise<'waiting'>(resolve => { timer = setTimeout(() => resolve('waiting'), waitMs); timer.unref?.(); }),
        new Promise<'aborted'>(resolve => { if (input.signal.aborted) resolve('aborted'); else input.signal.addEventListener('abort', () => resolve('aborted'), { once: true }); }),
      ]).finally(() => clearTimeout(timer));
      if (waited === 'waiting') return { status: 'consent_pending' };
      if (waited === 'aborted') return { status: 'unavailable' };
      if (waited.ok) {
        const harnessId = entry.identity.harnessId; const sessionId = entry.transcriptSessionId?.();
        if (harnessId) {
          // Retention must cover the harness transcript before the first byte of Gmail data reaches it.
          if (!options.recordTranscript || !sessionId) return { status: 'unavailable' };
          try { await options.recordTranscript({ harnessId, chatId: binding.chatId, sessionId, claim: waited.claim }); }
          catch (error: unknown) {
            console.warn('[google-data] Chat transcript retention unavailable', error instanceof Error ? error.name : 'UnknownError');
            return { status: 'unavailable' };
          }
        }
        return { status: 'authorized', claim: waited.claim };
      }
      const reason = waited.error instanceof GoogleCollectionClientError ? waited.error.reason : 'unavailable';
      if (reason === 'consent_declined') return { status: 'consent_declined' };
      if (reason === 'route_not_approved') return { status: 'route_not_eligible', routeLabel: entry.routeLabel, alternatives: await alternatives(input.ownerId, account, input.signal, entry.instanceId) };
      if (!(waited.error instanceof GoogleCollectionClientError)) console.warn('[google-data] Chat Gmail preparation failed', waited.error instanceof Error ? waited.error.name : 'UnknownError');
      return { status: 'unavailable' };
    },
  };
}
export type GmailChatProcessingGate = ReturnType<typeof createGmailChatProcessingGate>;
