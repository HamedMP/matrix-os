// Bump generation (and the fingerprint label) whenever migrations/messaging-v2.ts DDL changes.
export const MESSAGING_V2_SCHEMA_REVISION = {
  generation: 9,
  fingerprint: 'messaging-v2-rabbit-outbox-v9',
} as const;
