import type { Context } from 'hono';
import { GoogleDataRequestSchema, GoogleDataStampSchema, ResolvedGoogleRouteSchema, routeDigest,
  type GoogleDataRequest, type GoogleDataStamp, type ResolvedGoogleRoute } from '../profiles.js';
import type { GoogleDataAuthority } from '../authority.js';
import type { GoogleDataRepository } from '../repository.js';
import { GOOGLE_PROCESSING_HEADER, verifyGoogleProcessingEnvelope, type GmailAppCollectionClaim, type GoogleProcessingEnvelope } from './envelope.js';
import { googleCollectionActionKinds } from './collection-action-kinds.js';
import { resolveGmailAppCollectionRequest } from './app-collection.js';

export interface GoogleCollectionAdmissionDependencies {
  repository: Pick<GoogleDataRepository, 'snapshot'>;
  authority: Pick<GoogleDataAuthority, 'assertAuthorized' | 'revalidate'>;
  ledger: { consume(envelope: GoogleProcessingEnvelope): Promise<void> };
  /** Require authenticated machine AND signed-owner context. Public owner sessions,
   * legacy unsigned delegation and request-body assertions are insufficient. */
  resolveRuntime(context: Context): Promise<{ ownerId: string; machineToken: string } | null>;
  /** Exact canonical connection UUID, active Gmail service and current owner. */
  ownsGmailAccount(ownerId: string, googleAccountId: string): Promise<boolean>;
  /** App envelopes require the authenticated personal runtime and a native account. */
  app?: {
    ownsNativeGmailAccount(ownerId: string, googleAccountId: string): Promise<boolean>;
    /** True while the claim's app-grant revision is the newest its runtime has signed or reported. */
    grantCurrent(claim: GmailAppCollectionClaim): Promise<boolean>;
    repository: Pick<GoogleDataRepository, 'listReviewedProfiles'>;
    route: ResolvedGoogleRoute;
  };
  now?: () => Date;
}
export class GoogleCollectionAdmissionError extends Error {
  constructor() { super('Google data request unavailable'); this.name = 'GoogleCollectionAdmissionError'; }
}
function deny(): never { throw new GoogleCollectionAdmissionError(); }
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error: unknown) {
    if (error instanceof GoogleCollectionAdmissionError) throw error;
    // Dependencies may include provider/content-bearing diagnostics. Do not retain
    // a cause or log them at this boundary; callers receive only the fixed denial.
    throw new GoogleCollectionAdmissionError();
  }
}

/** Receiver of a trusted machine assertion, not remote live-run attestation.
 * Chat composition must check its live registry/generation and durably mark
 * Google context before minting. App composition must check the host's app
 * grant before signing and again before returning the result to the app.
 * This receiver resolves and rechecks the distinct durable app consent.
 * Host account-deletion admission must cover the
 * actual operation; repeated lookups cannot atomically fence external dispatch.
 * This helper performs no collection, approves no provider and stores no body. */
export function createGoogleCollectionAdmission(deps: GoogleCollectionAdmissionDependencies) {
  const now = deps.now ?? (() => new Date());
  return {
    admit(input: { context: Context; ownerId: string; googleAccountId: string; activeGmailUserId?: string;
      path: '/call' | '/read-call'; body: string }): Promise<{ beforeSend(signal: AbortSignal): Promise<void>; release(): Promise<void> }> {
      return guarded(async () => {
        const { context, ownerId, googleAccountId, activeGmailUserId, path, body } = input;
        const signal = context.req.raw.signal;
        const key = GoogleDataRequestSchema.pick({ ownerId: true, googleAccountId: true }).safeParse({ ownerId, googleAccountId });
        if (!key.success || googleAccountId !== googleAccountId.toLowerCase()) deny();
        let envelope: GoogleProcessingEnvelope | undefined;
        let stamp: GoogleDataStamp | undefined;
        function current(sendSignal?: AbortSignal) {
          const at = now().getTime();
          if (signal.aborted || sendSignal?.aborted || !Number.isSafeInteger(at) || at < 0 || envelope && envelope.expiresAt <= at
            || stamp && Date.parse(stamp.expiresAt) <= at) deny();
          return at;
        }
        async function activeAccount(sendSignal?: AbortSignal) {
          current(sendSignal);
          const active = envelope && 'appId' in envelope
            ? await deps.app?.ownsNativeGmailAccount(ownerId, googleAccountId)
            : await deps.ownsGmailAccount(ownerId, googleAccountId);
          current(sendSignal);
          if (active !== true) deny();
        }
        current();
        const runtime = await deps.resolveRuntime(context);
        current();
        if (!runtime || runtime.ownerId !== ownerId) deny();
        envelope = verifyGoogleProcessingEnvelope(context.req.header(GOOGLE_PROCESSING_HEADER) ?? '', {
          ownerId, machineToken: runtime.machineToken, method: context.req.method, path, body, now: current(),
        });
        if (envelope.googleAccountId !== googleAccountId) deny();
        await activeAccount();
        // The signed bytes identify the actual action. A caller cannot obtain
        // attachment access by minting a claim under a narrower text profile.
        const action = JSON.parse(body) as { service?: unknown; action?: unknown; connectionId?: unknown };
        if (action?.service !== 'gmail' || typeof action.action !== 'string') deny();
        const chatClaim = 'appId' in envelope ? undefined : envelope;
        const appClaim = 'appId' in envelope ? envelope : undefined;
        let request: GoogleDataRequest;
        if ('appId' in envelope) {
          // The runtime owns the app grant. A claim signed under a revision it has since replaced is refused
          // here, where its revision is recorded, and again in the final snapshot before every provider request.
          if (!deps.app || action.connectionId !== googleAccountId || await deps.app.grantCurrent(envelope) !== true) deny();
          current();
          const resolved = await resolveGmailAppCollectionRequest(deps.app.repository, envelope, action.action, deps.app.route);
          if (!resolved) deny();
          request = resolved;
        } else {
          const { purposeId, profileId, profileRevision, routeDigest: expectedRoute } = envelope;
          const { profile } = await deps.repository.snapshot({ ownerId, googleAccountId, purposeId, profileId });
          await activeAccount();
          if (!profile || profile.id !== profileId || profile.status !== 'reviewed' || profile.revision !== profileRevision
            || profile.input.ownerId !== ownerId || profile.input.purposeId !== purposeId) deny();
          const routes = profile.input.allowedModels.map(model => ResolvedGoogleRouteSchema.parse({ ...profile.input.binding, model }))
            .filter(route => routeDigest(route) === expectedRoute);
          if (routes.length !== 1 || googleCollectionActionKinds(action.action).some(kind => !profile.input.dataKinds.includes(kind))) deny();
          request = { ownerId, googleAccountId, purposeId, profileId, dataKinds: profile.input.dataKinds, resolvedRoute: routes[0]! };
        }
        function matchesClaim(value: GoogleDataStamp, sendSignal?: AbortSignal) {
          current(sendSignal);
          if (value.ownerId !== ownerId || value.googleAccountId !== googleAccountId || value.purposeId !== request.purposeId
            || value.profileId !== request.profileId || value.routeDigest !== routeDigest(request.resolvedRoute)) deny();
          if (chatClaim && (value.profileRevision !== chatClaim.profileRevision || value.consentId !== chatClaim.consentId
            || value.consentRevision !== chatClaim.consentRevision || value.expiresAt !== chatClaim.policyExpiresAt)) deny();
        }
        stamp = GoogleDataStampSchema.parse(await deps.authority.assertAuthorized(request));
        await activeAccount(); matchesClaim(stamp);
        const original: GoogleDataStamp = stamp;
        async function revalidate(sendSignal?: AbortSignal, appGrant?: GmailAppCollectionClaim) {
          await activeAccount(sendSignal);
          // The final durable read is one statement: consent, connection status and, before a provider request,
          // the app grant's newest revision. It covers changes during the lookup above, and nothing durable is
          // awaited after it, so no later change can be missed by an earlier approval.
          const checked = GoogleDataStampSchema.parse(await deps.authority.revalidate(original, request.resolvedRoute,
            { gmailUserId: activeGmailUserId, appGrant }));
          matchesClaim(checked, sendSignal);
          if (JSON.stringify(checked) !== JSON.stringify(original)) deny();
        }
        // One-use consumption follows current authority. A refusal after commit
        // intentionally burns this nonce; no collection or fresh grant follows.
        await deps.ledger.consume(envelope);
        await revalidate();
        return { beforeSend: signal => guarded(() => revalidate(signal, appClaim)), release: () => guarded(revalidate) };
      });
    },
  };
}
