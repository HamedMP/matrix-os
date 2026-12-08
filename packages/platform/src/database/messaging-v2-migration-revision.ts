// Bump generation (and the fingerprint label) whenever migrations/messaging-v2.ts DDL changes.
export const MESSAGING_V2_SCHEMA_REVISION = {
  generation: 15,
  fingerprint: 'messaging-v2-approval-outcomes-v15',
} as const;
