import { createChatRunRouteRegistry, type GoogleChatRunBinding } from './chat-run-routes.js';
import { createGmailChatProcessingGate, type GmailChatRouteAlternative } from './chat-gmail-gate.js';
import { GoogleCollectionClientError, type GoogleCollectionClientDependencies } from './collection-client.js';
import type { GoogleProcessingClaim } from './envelope.js';
import type { GoogleOwnerProfileDisclosure } from './owner-consent-client.js';
import type { GoogleContext } from './contexts-contracts.js';

/** Closed map from a reviewed profile's adapter identity to the chat route an owner can start. */
const ROUTES: Array<{ match: (profile: Pick<GoogleOwnerProfileDisclosure, 'connectionType' | 'harnessId'>) => boolean } & GmailChatRouteAlternative> = [
  { match: p => p.connectionType === 'managed', instanceId: 'matrix_pi_default', label: 'Matrix AI' },
  { match: p => p.connectionType === 'byo' && p.harnessId === 'scope-runtime:anthropic-messages', instanceId: 'matrix_pi_anthropic_api', label: 'Matrix AI with your Anthropic API key' },
  { match: p => p.connectionType === 'byo' && p.harnessId?.startsWith('scope-runtime:openai-') === true, instanceId: 'matrix_pi_openai_api', label: 'Matrix AI with your OpenAI API key' },
  { match: p => p.connectionType === 'subscription' && p.harnessId?.startsWith('scope-runtime:openai-') === true, instanceId: 'matrix_pi_chatgpt_plan', label: 'Matrix AI with your ChatGPT plan' },
  { match: p => p.harnessId === 'claude-code-cli', instanceId: 'claude_code_default', label: 'Claude Code' },
  { match: p => p.harnessId === 'codex-cli', instanceId: 'codex_default', label: 'Codex' },
  { match: p => p.harnessId === 'hermes-agent', instanceId: 'hermes_default', label: 'Hermes' },
];
export function gmailChatAlternatives(profiles: readonly Pick<GoogleOwnerProfileDisclosure, 'connectionType' | 'harnessId'>[]): GmailChatRouteAlternative[] {
  const seen = new Set<string>();
  return ROUTES.filter(route => profiles.some(route.match) && !seen.has(route.instanceId) && seen.add(route.instanceId))
    .map(({ instanceId, label }) => ({ instanceId, label }));
}

interface Bound {
  prepareCollection(binding: GoogleChatRunBinding, account: string, signal: AbortSignal,
    requestConsent: GoogleCollectionClientDependencies['requestConsent'], actionId: string): Promise<GoogleProcessingClaim>;
  disclosures(ownerId: string, googleAccountId: string, signal: AbortSignal): Promise<GoogleOwnerProfileDisclosure[]>;
  processingEnabled(ownerId: string): boolean;
  /** Harness ids whose native transcripts are registered and purged with Gmail retention. */
  transcriptCoverage: ReadonlySet<string>;
  recordTranscript(input: { harnessId: string; chatId: string; claim: GoogleProcessingClaim }): Promise<void>;
  /** Deletion-safe record of a native session that holds or will hold Gmail data. */
  recordSession(input: { ownerId: string; chatId: string; sessionId: string }): Promise<void>;
}
type InspectContext = (ownerId: string, chatId: string, signal: AbortSignal) => Promise<GoogleContext | null>;
/** Created before the integrations proxy and chat adapters; the Google broker runtime
 * binds collection once it starts. Until then every native Gmail chat call is refused. */
export function createGmailChatRuntime() {
  const routes = createChatRunRouteRegistry();
  let bound: Bound | undefined;
  let inspectContext: InspectContext | undefined;
  const gate = createGmailChatProcessingGate({ routes,
    prepareCollection: (...args) => bound ? bound.prepareCollection(...args) : Promise.reject(new GoogleCollectionClientError()),
    eligibleRoutes: async (ownerId, account, signal) => bound ? gmailChatAlternatives(await bound.disclosures(ownerId, account, signal)) : [],
    retentionCovered: harnessId => Boolean(harnessId && bound?.transcriptCoverage.has(harnessId)),
    recordTranscript: input => bound ? bound.recordTranscript(input) : Promise.reject(new GoogleCollectionClientError()) });
  return {
    routes,
    proxy: { gate, processingEnabled: (ownerId: string) => bound?.processingEnabled(ownerId) ?? false },
    bind(value: Bound) { bound = value; },
    /** Whether a chat already holds Gmail-derived context. Unknown runtime state is `unavailable`. */
    recordSession: (input: { ownerId: string; chatId: string; sessionId: string }) => bound ? bound.recordSession(input) : Promise.reject(new GoogleCollectionClientError()),
    /** Installed with the owner chat database, independent of the Google broker runtime. */
    bindContexts(value: InspectContext) { inspectContext = value; },
    async continuationState(ownerId: string, chatId: string, signal: AbortSignal): Promise<'ordinary' | 'gmail' | 'unavailable'> {
      if (!inspectContext) return 'unavailable';
      try {
        const context = await inspectContext(ownerId, chatId, signal);
        if (!context || context.availability === 'deleted' || context.sources.length === 0) return 'ordinary';
        return context.availability === 'available' ? 'gmail' : 'unavailable';
      } catch (error: unknown) {
        console.warn('[google-data] Chat Gmail context unavailable', error instanceof Error ? error.name : 'UnknownError');
        return 'unavailable';
      }
    },
    /** Before a run in a Gmail-bearing chat starts: every saved source must already be authorized and
     * consented for this run's own registered route. Never prompts. Returns the claims, or throws. */
    async admitContinuation(input: { ownerId: string; runId: string; signal: AbortSignal }): Promise<GoogleProcessingClaim[]> {
      const found = routes.lookup(input.ownerId, input.runId);
      const harnessId = found?.entry.identity.harnessId;
      if (!bound || !inspectContext || !found || !harnessId || !bound.transcriptCoverage.has(harnessId)) throw new GoogleCollectionClientError('route_not_approved');
      const context = await inspectContext(input.ownerId, found.binding.chatId, input.signal);
      if (!context || context.availability !== 'available') throw new GoogleCollectionClientError();
      const accounts = [...new Set(context.sources.map(source => {
        if (source.purposeId !== 'mail-assistance' || source.state !== 'active') throw new GoogleCollectionClientError();
        return source.googleAccountId;
      }))];
      const claims: GoogleProcessingClaim[] = [];
      for (const account of accounts) {
        claims.push(await bound.prepareCollection(found.binding, account, input.signal, async () => false, 'search'));
      }
      // Registered before launch: any native session this run creates is already covered by purge.
      for (const claim of claims) await bound.recordTranscript({ harnessId, chatId: found.binding.chatId, claim });
      return claims;
    },
    close() { bound = undefined; routes.close(); },
  };
}
export type GmailChatRuntime = ReturnType<typeof createGmailChatRuntime>;
