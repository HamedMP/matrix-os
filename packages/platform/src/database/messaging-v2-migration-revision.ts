// Bump generation (and the fingerprint label) whenever migrations/messaging-v2.ts DDL changes.
export const MESSAGING_V2_SCHEMA_REVISION = {
  generation: 17,
  fingerprint: 'messaging-v2-slack-prompt-decisions-v17',
} as const;
