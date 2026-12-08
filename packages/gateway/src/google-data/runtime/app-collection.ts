import type { GoogleDataRequest } from '../profiles.js';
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

/** Select an operator-reviewed profile for this app's direct mailbox access.
 * The owner still has to separately consent to this purpose and account. */
export async function resolveGmailAppCollectionRequest(
  repository: Pick<GoogleDataRepository, 'listReviewedProfiles'>,
  claim: GmailAppCollectionClaim,
  action: string,
): Promise<GoogleDataRequest | null> {
  if (!gmailAppActionAllowed(action)) return null;
  const { ownerId, googleAccountId, appId } = claim;
  const purposeId = `gmail-app:${appId.replaceAll('/', ':')}`;
  const profiles = await repository.listReviewedProfiles(ownerId);
  const matches = profiles.filter(({ input }) => {
    const { binding } = input;
    return input.ownerId === ownerId && input.purposeId === purposeId && input.allowedModels.includes('none')
      && binding.harnessId === 'matrix-app-capabilities' && binding.credentialKind === 'harness_profile'
      && binding.providerId === 'gmail' && binding.endpoint === 'https://gmail.googleapis.com/' && binding.recipientChain.length === 1;
  });
  if (matches.length !== 1) return null;
  const profile = matches[0]!;
  return { ownerId, googleAccountId, purposeId, profileId: profile.id,
    dataKinds: googleCollectionActionKinds(action), resolvedRoute: { ...profile.input.binding, model: 'none' } };
}
