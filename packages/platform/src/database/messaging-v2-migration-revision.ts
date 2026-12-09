// Bump generation (and the fingerprint label) whenever migrations/messaging-v2.ts DDL changes.
export const MESSAGING_V2_SCHEMA_REVISION = {
  generation: 14,
  fingerprint: 'messaging-v2-rabbit-review-fixes-v14',
} as const;
