// Bump generation (and the fingerprint label) whenever migrations/messaging-v2.ts DDL changes.
export const MESSAGING_V2_SCHEMA_REVISION = {
  generation: 12,
  fingerprint: 'messaging-v2-slack-review-fixes-v12',
} as const;
