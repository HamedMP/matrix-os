import { z } from "zod/v4";
import { APP_BRIDGE_STORED_VALUE_PREFIX, MAX_APP_DATABASE_REQUEST_BYTES, MAX_APP_KV_REQUEST_BYTES } from "#app-capabilities";

/**
 * The owner key-value bridge behind `MatrixOS.readData`, `writeData` and
 * `onDataChange`. The web shell and Electron Desktop both post to the gateway's
 * `/api/bridge/data` route and store values in the same envelope, so an app
 * reads what either host wrote.
 */

/** Electron Desktop app view -> main process: one read or write of the bound app. */
export const APP_DATA_CHANNEL = "native-app:data";
/** Electron Desktop main process -> app view: a key of this app changed. */
export const APP_DATA_CHANGE_CHANNEL = "native-app:data-change";
/** Same budget the web shell gives owner key-value requests. */
export const APP_DATA_TIMEOUT_MS = 10_000;
export const MAX_APP_DATA_KEY_LENGTH = 512;
/** `onDataChange` listeners one app document may hold. */
export const MAX_APP_DATA_CHANGE_LISTENERS = 64;
/** The message both hosts reject a failed key-value request with. */
export const APP_DATA_REQUEST_FAILED = "MatrixOS bridge data request failed";

/** The gateway's storage name for an app or key: unsupported characters are removed. */
export function appDataStorageName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "");
}

/** Keys the gateway accepts: anything that keeps at least one supported character. */
export const AppDataKeySchema = z.string().min(1).max(MAX_APP_DATA_KEY_LENGTH)
  .refine((key) => appDataStorageName(key).length > 0);

export const AppDataRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read"), key: AppDataKeySchema }),
  z.strictObject({ action: z.literal("write"), key: AppDataKeySchema, value: z.string() }),
]);
export type AppDataRequest = z.infer<typeof AppDataRequestSchema>;

/** Fixed-table writes from the first-party People and Chores app bridges. */
const PersonalAppRowIdSchema = z.uuid().transform((id) => id.toLowerCase());
const RawAppTextSchema = z.string().max(MAX_APP_DATABASE_REQUEST_BYTES).nullable();
export const PeopleMergeSnapshotSchema = z.strictObject({
  id: PersonalAppRowIdSchema,
  name: RawAppTextSchema,
  relation: RawAppTextSchema,
  last_contact_on: RawAppTextSchema,
  last_contact_channel: RawAppTextSchema,
  rhythm_days: z.number().int().nullable(),
  birthday: RawAppTextSchema,
  since: RawAppTextSchema,
  notes: RawAppTextSchema,
});
export const ChoreAssignmentSnapshotSchema = z.strictObject({
  id: PersonalAppRowIdSchema, assignee: RawAppTextSchema,
});
export const MergePeopleInputSchema = z.strictObject({
  keep: PeopleMergeSnapshotSchema, duplicate: PeopleMergeSnapshotSchema,
});
export const AcceptChoreSwapInputSchema = z.strictObject({
  swapId: PersonalAppRowIdSchema, chore: ChoreAssignmentSnapshotSchema, withChore: ChoreAssignmentSnapshotSchema,
});
export const PersonalWritesAvailableSchema = z.strictObject({ action: z.literal("personalWritesAvailable") });
export const PersonalWritesAvailabilitySchema = z.strictObject({ available: z.boolean() });
export const MergePeopleActionSchema = MergePeopleInputSchema.extend({ action: z.literal("mergePeople") });
export const AcceptChoreSwapActionSchema = AcceptChoreSwapInputSchema.extend({ action: z.literal("acceptChoreSwap") });
const BirthdayGiftIdeasSchema = z.array(z.string().refine((value) => value.length <= 200 && value.trim().length > 0)).max(20)
  .refine((ideas) => new Set(ideas).size === ideas.length);
export const UpdateBirthdayGiftIdeasInputSchema = z.strictObject({
  dateId: PersonalAppRowIdSchema, expected: z.array(z.string()).nullable(), next: BirthdayGiftIdeasSchema,
});
export const UpdateBirthdayGiftIdeasActionSchema = UpdateBirthdayGiftIdeasInputSchema.extend({ action: z.literal("updateBirthdayGiftIdeas") });
export const UpdateBirthdayGiftIdeasResultSchema = z.union([
  z.strictObject({ ok: z.literal(true), giftIdeas: BirthdayGiftIdeasSchema }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(["stale", "missing"]) }),
]);
export function isPersonalAppWriteAction(action: string): boolean {
  return action === "personalWritesAvailable" || action === "mergePeople" || action === "acceptChoreSwap" || action === "updateBirthdayGiftIdeas";
}
export const MergePeopleResultSchema = z.union([
  z.strictObject({ ok: z.literal(true), person: PeopleMergeSnapshotSchema, removedId: PersonalAppRowIdSchema }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(["stale", "notes_too_long"]) }),
]);
export const AcceptChoreSwapResultSchema = z.union([
  z.strictObject({ ok: z.literal(true), outcome: z.literal("accepted"), swapId: PersonalAppRowIdSchema,
    assignments: z.tuple([ChoreAssignmentSnapshotSchema, ChoreAssignmentSnapshotSchema]) }),
  z.strictObject({ ok: z.literal(true), outcome: z.literal("already_accepted"), swapId: PersonalAppRowIdSchema }),
  z.strictObject({ ok: z.literal(false), reason: z.literal("stale") }),
]);
export type PeopleMergeSnapshot = z.infer<typeof PeopleMergeSnapshotSchema>;
export type ChoreAssignmentSnapshot = z.infer<typeof ChoreAssignmentSnapshotSchema>;
export type MergePeopleInput = z.infer<typeof MergePeopleInputSchema>;
export type AcceptChoreSwapInput = z.infer<typeof AcceptChoreSwapInputSchema>;
export type MergePeopleResult = z.infer<typeof MergePeopleResultSchema>;
export type AcceptChoreSwapResult = z.infer<typeof AcceptChoreSwapResultSchema>;
export type UpdateBirthdayGiftIdeasInput = z.infer<typeof UpdateBirthdayGiftIdeasInputSchema>;
export type UpdateBirthdayGiftIdeasResult = z.infer<typeof UpdateBirthdayGiftIdeasResultSchema>;

/** Bytes of the gateway request body for `request` on behalf of `app`. */
export function appDataRequestBytes(app: string, request: AppDataRequest): number {
  return new TextEncoder().encode(JSON.stringify({ ...request, app })).byteLength;
}

export function isAppDataRequestWithinLimit(app: string, request: AppDataRequest): boolean {
  return appDataRequestBytes(app, request) <= MAX_APP_KV_REQUEST_BYTES;
}

/** Results cross Electron's contextBridge, which drops error details. */
export const AppDataResultSchema = z.union([
  z.strictObject({ ok: z.literal(true), value: z.unknown().optional() }),
  z.strictObject({ ok: z.literal(false) }),
]);
export type AppDataResult = z.infer<typeof AppDataResultSchema>;

export const AppDataChangeSchema = z.strictObject({
  app: z.string().min(1).max(256),
  key: z.string().min(1).max(MAX_APP_DATA_KEY_LENGTH),
});
export type AppDataChange = z.infer<typeof AppDataChangeSchema>;

/** The gateway reports changes under its storage name, which drops a nested identity's separators. */
export function isAppDataChangeForIdentity(identity: string, changedApp: string): boolean {
  return changedApp === identity || changedApp === appDataStorageName(identity);
}

/**
 * Persist values in an explicit envelope. Ordinary strings (including
 * JSON-looking ones) survive, and structured values round-trip through the
 * string-backed gateway route.
 */
export function encodeAppDataValue(value: unknown): string {
  const envelope = value === undefined ? { undefined: true } : { value };
  return `${APP_BRIDGE_STORED_VALUE_PREFIX}${JSON.stringify(envelope)}`;
}

export function decodeAppDataValue(stored: unknown): unknown {
  if (typeof stored !== "string" || !stored.startsWith(APP_BRIDGE_STORED_VALUE_PREFIX)) return stored;
  try {
    const envelope: unknown = JSON.parse(stored.slice(APP_BRIDGE_STORED_VALUE_PREFIX.length));
    if (!envelope || typeof envelope !== "object") return stored;
    if ((envelope as { undefined?: unknown }).undefined === true) return undefined;
    if (Object.hasOwn(envelope, "value")) return (envelope as { value: unknown }).value;
  } catch (error: unknown) {
    // A malformed or legacy value that shares the prefix stays a string:
    // decoding must never corrupt persisted data.
    console.warn("[app-data] stored value is not an envelope", error instanceof Error ? error.name : "UnknownError");
  }
  return stored;
}
