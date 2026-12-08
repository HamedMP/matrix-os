// Bump generation (and the fingerprint label) whenever migrations/messaging-v2.ts DDL changes.
export const MESSAGING_V2_SCHEMA_REVISION = {
  generation: 5,
  fingerprint: 'messaging-v2-slack-progress-v5',
} as const;
