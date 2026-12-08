// Bump generation (and the fingerprint label) whenever migrations/messaging-v2.ts DDL changes.
export const MESSAGING_V2_SCHEMA_REVISION = {
  generation: 11,
  fingerprint: 'messaging-v2-spend-cap-revisions-v11',
} as const;
