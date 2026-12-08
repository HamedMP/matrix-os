// Bump generation (and the fingerprint label) whenever migrations/messaging-v2.ts DDL changes.
export const MESSAGING_V2_SCHEMA_REVISION = {
  generation: 13,
  fingerprint: 'messaging-v2-rabbit-review-fixes-v13',
} as const;
