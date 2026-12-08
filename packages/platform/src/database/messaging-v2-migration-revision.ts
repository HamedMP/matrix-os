// Bump generation (and the fingerprint label) whenever migrations/messaging-v2.ts DDL changes.
export const MESSAGING_V2_SCHEMA_REVISION = {
  generation: 16,
  fingerprint: 'messaging-v2-telegram-approval-poll-v16',
} as const;
