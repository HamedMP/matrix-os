import { z } from "zod/v4";

export const WHITEBOARD_DRAFT_PATH = "/api/bridge/whiteboard-drafts";
export const MAX_WHITEBOARD_DRAFT_BYTES = 8 * 1024 * 1024;
// JSON escaping can double the serialized scene when it travels as a string.
export const MAX_WHITEBOARD_DRAFT_REQUEST_BYTES = MAX_WHITEBOARD_DRAFT_BYTES * 2 + 8192;
export const MAX_WHITEBOARD_DRAFTS = 8;

const Revision = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const DraftFields = z.strictObject({
  draftId: z.uuid(),
  boardId: z.uuid(),
  name: z.string().trim().min(1).max(120),
  baseRevision: Revision.nullable(),
  revision: Revision,
  payload: z.string().min(1).max(MAX_WHITEBOARD_DRAFT_BYTES),
});
export const WhiteboardDraftHeaderSchema = DraftFields.omit({ payload: true }).extend({
  updatedAt: z.number().int().nonnegative(),
});
export const WhiteboardDraftRecordSchema = WhiteboardDraftHeaderSchema.extend({
  payload: DraftFields.shape.payload,
});
export const WhiteboardDraftRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("read"), draftId: z.uuid() }),
  z.strictObject({ action: z.literal("put"), draft: DraftFields }),
  z.strictObject({ action: z.literal("remove"), draftId: z.uuid(), revision: Revision }),
]);

export type WhiteboardDraftRequest = z.infer<typeof WhiteboardDraftRequestSchema>;
export type WhiteboardDraftHeader = z.infer<typeof WhiteboardDraftHeaderSchema>;
export type WhiteboardDraftRecord = z.infer<typeof WhiteboardDraftRecordSchema>;
export type WhiteboardDraftInput = z.infer<typeof DraftFields>;

export interface WhiteboardDraftApi {
  request(input: WhiteboardDraftRequest): Promise<unknown>;
}
