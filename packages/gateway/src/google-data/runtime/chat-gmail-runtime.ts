import { createChatRunRouteRegistry, type GoogleChatRunBinding } from './chat-run-routes.js';
import { createGmailChatProcessingGate, type GmailChatRouteAlternative } from './chat-gmail-gate.js';
import { GoogleCollectionClientError, type GoogleCollectionClientDependencies } from './collection-client.js';
import type { GoogleProcessingClaim } from './envelope.js';
import type { GoogleOwnerProfileDisclosure } from './owner-consent-client.js';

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
  recordTranscript(input: { harnessId: string; chatId: string; sessionId: string; claim: GoogleProcessingClaim }): Promise<void>;
}
/** Created before the integrations proxy and chat adapters; the Google broker runtime
 * binds collection once it starts. Until then every native Gmail chat call is refused. */
export function createGmailChatRuntime() {
  const routes = createChatRunRouteRegistry();
  let bound: Bound | undefined;
  const gate = createGmailChatProcessingGate({ routes,
    prepareCollection: (...args) => bound ? bound.prepareCollection(...args) : Promise.reject(new GoogleCollectionClientError()),
    eligibleRoutes: async (ownerId, account, signal) => bound ? gmailChatAlternatives(await bound.disclosures(ownerId, account, signal)) : [],
    retentionCovered: harnessId => Boolean(harnessId && bound?.transcriptCoverage.has(harnessId)),
    recordTranscript: input => bound ? bound.recordTranscript(input) : Promise.reject(new GoogleCollectionClientError()) });
  return {
    routes,
    proxy: { gate, processingEnabled: (ownerId: string) => bound?.processingEnabled(ownerId) ?? false },
    bind(value: Bound) { bound = value; },
    close() { bound = undefined; routes.close(); },
  };
}
export type GmailChatRuntime = ReturnType<typeof createGmailChatRuntime>;
