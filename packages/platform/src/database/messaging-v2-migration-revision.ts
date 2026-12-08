// Bump generation (and the fingerprint label) whenever migrations/messaging-v2.ts DDL changes.
export const MESSAGING_V2_SCHEMA_REVISION = {
  generation: 8,
  fingerprint: 'messaging-v2-channel-route-revisions-v8',
} as const;
