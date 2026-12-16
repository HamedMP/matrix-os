import { createHash } from 'node:crypto';
import { routeMatchesProfile, type GoogleDataRequest, type ResolvedGoogleRoute } from '../profiles.js';
import type { GoogleDataRepository } from '../repository.js';
import { googleCollectionActionKinds } from './collection-action-kinds.js';
import type { GmailAppCollectionClaim } from './envelope.js';

const mailActions = [
  'list_threads_query', 'get_thread', 'get_label', 'list_drafts', 'create_html_draft',
  'create_reply_draft', 'update_draft', 'delete_draft', 'send_draft', 'batch_modify',
  'get_profile', 'get_message', 'get_attachment', 'list_labels', 'list_history', 'search',
];

export function gmailAppActionAllowed(action: string): boolean {
  return mailActions.includes(action);
}

/** Bind review to the active Google OAuth client identity. Refreshes and
 * secret rotations for the same OAuth client preserve the route identity. */
export function nativeGmailAppCollectionRoute(clientId: string): ResolvedGoogleRoute {
  const endpoint = 'https://gmail.googleapis.com/';
  const providerAccountId = 'matrix-native-gmail';
  return {
    providerId: 'gmail', providerAccountId, endpoint, credentialKind: 'harness_profile',
    credentialGeneration: 'oauth-client', credentialFingerprint: createHash('sha256').update(clientId).digest('hex'),
    harnessId: 'matrix-app-capabilities', harnessRevision: '1', model: 'none',
    recipientChain: [{ recipientId: 'gmail', accountId: providerAccountId, endpoint }],
  };
}

/** Select an operator-reviewed profile for this app's direct mailbox access.
 * The owner still has to separately consent to this purpose and account. */
export async function resolveGmailAppCollectionRequest(
  repository: Pick<GoogleDataRepository, 'listReviewedProfiles'>,
  claim: GmailAppCollectionClaim,
  action: string,
  route: ResolvedGoogleRoute,
): Promise<GoogleDataRequest | null> {
  if (!gmailAppActionAllowed(action)) return null;
  const { ownerId, googleAccountId, appId } = claim;
  const purposeId = `gmail-app:${appId.replaceAll('/', ':')}`;
  const profiles = await repository.listReviewedProfiles(ownerId);
  const matches = profiles.filter(({ input }) =>
    input.ownerId === ownerId && input.purposeId === purposeId && routeMatchesProfile(route, input));
  if (matches.length !== 1) return null;
  const profile = matches[0]!;
  return { ownerId, googleAccountId, purposeId, profileId: profile.id,
    dataKinds: googleCollectionActionKinds(action), resolvedRoute: route };
}
