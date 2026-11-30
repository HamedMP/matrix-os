import { COLLABORATION_DIRECT_LIMITS, CollaborationIdSchema, MAX_APP_DATABASE_REQUEST_BYTES, WHITEBOARD_SHARED_SAVE_TIMEOUT_MS } from "@matrix-os/contracts";
import { CollaborationDirectError, type CollaborationDirectClient } from "@matrix-os/ui/collaboration-direct-client";
import { z } from "zod/v4";

const Revision = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const AssetId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const Snapshot = z.strictObject({ id: z.uuid(), name: z.string().max(120), doc: z.unknown(), revision: Revision.nullable(), canEdit: z.boolean() });
const AssetRequest = z.object({ filter: z.strictObject({ board_id: z.uuid(), file_id: z.strictObject({ $in: z.array(AssetId).max(6) }) }) });
const AssetReply = z.strictObject({ dataUrl: z.string().max(800_000) });
const SaveRequest = z.object({ input: z.looseObject({ id: z.uuid(), revision: z.uuid() }) });
const EditReply = z.strictObject({ ok: z.literal(true), revision: Revision.optional(), received: z.number().int().nonnegative().optional() });
const PART_BYTES = 48 * 1024;

export function createSharedWhiteboardQuery(scope: string, direct: Pick<CollaborationDirectClient, "request">) {
  const scopeId = CollaborationIdSchema.parse(scope);
  const path = `/api/collaboration/scopes/${scopeId}/whiteboard`;
  let latest: z.infer<typeof Snapshot> | undefined;
  async function board(signal: AbortSignal) {
    latest = Snapshot.parse(await direct.request(scopeId, "GET", path, undefined, undefined, signal));
    return latest;
  }

  async function stage(input: z.infer<typeof SaveRequest>["input"], signal: AbortSignal): Promise<void> {
    // Match the iframe's whole-save budget while leaving time to report a host timeout.
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(WHITEBOARD_SHARED_SAVE_TIMEOUT_MS - 5000)]);
    const post = async (request: unknown) => {
      deadline.throwIfAborted();
      return EditReply.parse(await direct.request(scopeId, "POST", `${path}/edits`, request, undefined, deadline));
    };
    const encoder = new TextEncoder();
    const inline = { action: "save", input };
    if (encoder.encode(JSON.stringify(inline)).length <= COLLABORATION_DIRECT_LIMITS.httpJsonBytes) {
      await post(inline);
      return;
    }
    const payload = encoder.encode(JSON.stringify(input));
    if (payload.length > MAX_APP_DATABASE_REQUEST_BYTES) throw new Error("Whiteboard edit is too large");
    const stageId = input.revision;
    const digest = await crypto.subtle.digest("SHA-256", payload);
    const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const { received } = await post({ action: "begin", stageId, size: payload.length, sha256 });
    if (received === undefined || received > payload.length) throw new Error("Whiteboard upload is unavailable");
    for (let offset = received; offset < payload.length; offset += PART_BYTES) {
      const data = btoa(String.fromCharCode(...payload.subarray(offset, offset + PART_BYTES)));
      await post({ action: "part", stageId, offset, data });
    }
    await post({ action: "finish", stageId });
  }

  return async (input: unknown, signal: AbortSignal): Promise<unknown> => {
    const request = z.object({ action: z.string(), table: z.string().optional() }).parse(input);
    if (request.action === "find" && request.table === "scenes") {
      const { id, name } = await board(signal);
      return [{ id, name }];
    }
    if (request.action === "findOne" && request.table === "scenes") {
      const { id } = z.object({ id: z.uuid() }).parse(input);
      const current = await board(signal);
      if (id !== current.id) return null;
      return { ...current, revision: current.revision ? { token: current.revision } : null };
    }
    if (request.action === "find" && request.table === "assets") {
      const { filter } = AssetRequest.parse(input);
      const current = latest;
      if (!current || current.id !== filter.board_id || !current.revision) throw new Error("Whiteboard asset unavailable");
      return Promise.all(filter.file_id.$in.map(async (assetId) => {
        const value = AssetReply.parse(await direct.request(scopeId, "GET", `${path}/assets/${assetId}?revision=${current.revision}`, undefined, undefined, signal));
        return { file_id: assetId, data_url: value.dataUrl };
      }));
    }
    if (request.action === "saveWhiteboardScene") {
      const { input: update } = SaveRequest.parse(input);
      if (!latest?.canEdit || update.id !== latest.id || Object.hasOwn(update, "createName")) throw new Error("Whiteboard edit unavailable");
      try {
        await stage(update, signal);
        return { ok: true };
      } catch (error: unknown) {
        if (error instanceof CollaborationDirectError && error.code === "conflict") return { ok: false };
        throw error;
      }
    }
    throw new Error("Whiteboard operation unavailable");
  };
}
