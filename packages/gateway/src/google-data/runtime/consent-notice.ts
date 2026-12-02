import type { z } from 'zod/v4';
import type { GooglePolicyDisclosureSchema } from './profile-resolution.js';

export const GMAIL_CONSENT_TITLE = 'Allow this AI to use Gmail data?';
const KINDS = { 'gmail-metadata': 'Email details', 'gmail-content': 'Email contents',
  'gmail-attachments': 'Attachments', 'google-derived-context': 'Saved email context' } as const;

/** The owner-facing Gmail processing notice, shared by every chat harness. */
export function gmailConsentDescription(input: { disclosure: z.infer<typeof GooglePolicyDisclosureSchema>; expiresAt: string;
  accountLabel?: string; routeLabel?: string }): string {
  const { disclosure } = input;
  const seconds = disclosure.retention.maxAgeSeconds;
  const unit = seconds % 86400 === 0 ? [seconds / 86400, 'day'] as const
    : seconds % 3600 === 0 ? [seconds / 3600, 'hour'] as const
      : seconds % 60 === 0 ? [seconds / 60, 'minute'] as const : [seconds, 'second'] as const;
  const duration = `${unit[0]} ${unit[1]}${unit[0] === 1 ? '' : 's'}`;
  return [
    ...(input.accountLabel ? [`Account: ${input.accountLabel}`] : []),
    ...(input.routeLabel ? [`AI route: ${input.routeLabel}`] : []),
    `Purpose: ${disclosure.purpose}`,
    `Recipients: ${disclosure.recipients.map(recipient => `${recipient.name} (${recipient.role})`).join(', ')}`,
    `Data: ${disclosure.dataKinds.map(kind => KINDS[kind]).join(', ')}`,
    `Retention: up to ${duration}`, `Permission expires: ${input.expiresAt}`,
    'This permission is separate from connecting Gmail.',
  ].join('\n');
}
