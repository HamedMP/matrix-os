import { randomUUID } from "node:crypto";
import {
  CollaborationIdSchema,
  CollaborationRuntimeIdSchema,
  CollaborationWhiteboardShareRequestSchema,
} from "@matrix-os/contracts";
import type { Context, Hono } from "hono";
import { CompiledQuery, sql, type Transaction } from "kysely";
import sharp from "sharp";
import { z } from "zod/v4";
import { saveWhiteboardScene, type WhiteboardSceneSave } from "../whiteboard-storage.js";
import { CollaborationAuthorizationError } from "./authority.js";
import type { OwnerCollaborationDatabase } from "./database.js";
import { DirectAuthError } from "./direct-auth.js";
import { readDirectCredentials } from "./direct-routes.js";
import { appendMutationRecords, CollaborationRepositoryError, type ScopeRow } from "./repository-shared.js";
import { handleWhiteboardEditStage, WhiteboardEditRequest } from "./whiteboard-edit-stages.js";
import {
  authorizeCurrentScope,
  exactQuery,
  handle,
  notifyScope,
  ownerRuntimeIdentity,
  readJson,
  requireOrganizationMembership,
  type CollaborationRouteOptions,
} from "./route-support.js";

const WhiteboardAssetId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const AssetQuery = z.strictObject({ revision: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
const OWNER_SETUP = "/api/collaboration/runtimes/:runtimeId/whiteboards";
const BOARD = "/api/collaboration/scopes/:scopeId/whiteboard";
const MAX_IMAGE_PIXELS = 16_000_000;

function missing() {
  return new CollaborationAuthorizationError("not_found", "Whiteboard not found");
}

async function inspectImage(dataUrl: string): Promise<void> {
  const separator = dataUrl.indexOf(",");
  const type = dataUrl.slice(0, separator);
  const bytes = Buffer.from(dataUrl.slice(separator + 1), "base64");
  let image: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    image = await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, animated: true }).metadata();
  } catch (error: unknown) {
    if (!(error instanceof Error)) console.warn("[whiteboard] image inspection failed", typeof error);
    throw new SyntaxError("Whiteboard image is invalid");
  }
  if (!image.width || !image.height || image.width * image.height > MAX_IMAGE_PIXELS
    || type !== `data:image/${image.format};base64`) throw new SyntaxError("Whiteboard image is invalid");
}

async function readBoard(transaction: Transaction<OwnerCollaborationDatabase>, boardId: string) {
  const { rows: [board] } = await sql<{ id: string; name: string; doc: unknown; revision: string | null }>`
    SELECT id, name, doc, revision->>'token' AS revision FROM whiteboard.scenes
    WHERE id = ${boardId}::uuid
  `.execute(transaction);
  if (!board) throw missing();
  return board;
}

async function withBoardScope<T>(
  options: CollaborationRouteOptions,
  c: Context,
  execute: (transaction: Transaction<OwnerCollaborationDatabase>, scope: ScopeRow, canEdit: boolean, actorId: string) => Promise<T>,
  body?: Uint8Array,
): Promise<T> {
  const scopeId = CollaborationIdSchema.parse(c.req.param("scopeId"));
  const context = await authorizeCurrentScope(options, c, body ?? new Uint8Array(), body ? "mutate_resource" : "read", scopeId);
  if (context.resourceKind !== "whiteboard") throw missing();
  return options.repository.db.transaction().execute(async (transaction) => {
    const query = transaction.selectFrom("collaboration_scopes").selectAll()
      .where("id", "=", scopeId).where("kind", "=", "whiteboard").where("resource_id", "=", context.resourceId)
      .where("owner_id", "=", context.ownerId).where("organization_id", "=", context.organizationId)
      .where("lifecycle", "=", "shared").where("deleted_at", "is", null)
      .where("authority_runtime_id", "=", context.authorityRuntimeId)
      .where("authority_generation", "=", context.authorityGeneration).where("auth_epoch", "=", context.authEpoch);
    const current = await (body ? query.forUpdate() : query.forShare()).executeTakeFirst();
    if (!current) throw missing();
    return execute(transaction, current, context.role !== "viewer", context.actorId);
  });
}

export function registerWhiteboardCollaborationRoutes(routes: Hono, options: CollaborationRouteOptions): void {
  routes.post(OWNER_SETUP, (c) => handle(c, async () => {
    if (!options.ownerRuntimeSessions || !readDirectCredentials(c)) {
      throw new DirectAuthError("invalid_signature", "Owner runtime session is required");
    }
    const { value, bytes } = await readJson(c);
    const { boardId, organizationId } = CollaborationWhiteboardShareRequestSchema.parse(value);
    const proof = await ownerRuntimeIdentity(options, c, bytes, CollaborationRuntimeIdSchema.parse(c.req.param("runtimeId")), organizationId);
    await requireOrganizationMembership(options, proof.actorId, organizationId);
    const db = options.repository.db;
    const id = await db.transaction().execute(async (transaction) => {
      const now = (options.now?.() ?? new Date()).toISOString();
      const inserted = await transaction.insertInto("collaboration_scopes").values({
        id: randomUUID(), owner_type: "personal", owner_id: proof.ownerId,
        organization_id: organizationId, kind: "whiteboard", resource_id: boardId,
        parent_scope_id: null, membership_mode: "direct", lifecycle: "shared", revision: 1, auth_epoch: 1,
        authority_runtime_id: proof.runtimeId, authority_generation: proof.authorityGeneration ?? 1,
        execution_generation: null, execution_eligibility: null, created_at: now, updated_at: now, deleted_at: null,
      }).onConflict((conflict) => conflict.columns(["owner_type", "owner_id", "kind", "resource_id"])
        .where("deleted_at", "is", null).where("lifecycle", "!=", "deleted").doNothing()).returningAll().executeTakeFirst();
      const scope = inserted ?? await transaction.selectFrom("collaboration_scopes").selectAll()
        .where("owner_type", "=", "personal").where("owner_id", "=", proof.ownerId)
        .where("kind", "=", "whiteboard").where("resource_id", "=", boardId)
        .where("deleted_at", "is", null).where("lifecycle", "!=", "deleted").forUpdate().executeTakeFirst();
      if (!scope || scope.organization_id !== organizationId || scope.lifecycle !== "shared"
        || scope.authority_runtime_id !== proof.runtimeId || Number(scope.authority_generation) !== (proof.authorityGeneration ?? 1)) {
        throw new CollaborationRepositoryError("conflict", "Whiteboard share is unavailable");
      }
      // Fence a concurrent owner delete until the scope creation commits.
      const board = await sql`SELECT id FROM whiteboard.scenes WHERE id = ${boardId}::uuid FOR KEY SHARE`.execute(transaction);
      if (board.rows.length !== 1) throw missing();
      if (inserted) {
        await transaction.insertInto("collaboration_members").values({
          scope_id: scope.id, actor_id: proof.actorId, organization_id: organizationId,
          role: "owner", status: "accepted", invitation_id: null, invited_by: proof.actorId,
          accepted_at: now, expires_at: null, revision: 1, joined_at: now, updated_at: now, dispositioned_at: null,
        }).execute();
        await appendMutationRecords(transaction, {
          scope, actorId: proof.actorId, action: "scope.created", recipients: [{ actorId: proof.actorId }],
          discoveryState: "accepted", now,
        });
      }
      return scope.id;
    });
    await notifyScope(options, id);
    return c.json({ scopeId: id }, 201);
  }));

  routes.get(BOARD, (c) => handle(c, async () => {
    exactQuery(c, []);
    const board = await withBoardScope(options, c, async (transaction, scope, canEdit) => ({
      ...await readBoard(transaction, scope.resource_id), canEdit,
    }));
    return c.json(board);
  }));

  routes.get(`${BOARD}/assets/:assetId`, (c) => handle(c, async () => {
    const assetId = WhiteboardAssetId.parse(c.req.param("assetId"));
    const { revision } = AssetQuery.parse(exactQuery(c, ["revision"]));
    const asset = await withBoardScope(options, c, async (transaction, scope) => {
      const { rows: [row] } = await sql<{ revision: string | null; data_url: string | null }>`
        SELECT scene.revision->>'token' AS revision, asset.data_url
        FROM whiteboard.scenes AS scene
        LEFT JOIN whiteboard.assets AS asset ON asset.board_id = scene.id AND asset.file_id = ${assetId}
          AND octet_length(asset.data_url) <= 800000 AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(scene.doc->'elements') = 'array'
              THEN scene.doc->'elements' ELSE '[]'::jsonb END) AS element
            WHERE element->>'type' = 'image' AND element->>'fileId' = ${assetId}
              AND element->>'isDeleted' IS DISTINCT FROM 'true'
          )
        WHERE scene.id = ${scope.resource_id}::uuid
      `.execute(transaction);
      if (!row) throw missing();
      if (row.revision !== revision) throw new CollaborationRepositoryError("conflict", "Whiteboard revision changed");
      if (!row.data_url) throw missing();
      return { dataUrl: row.data_url };
    });
    return c.json(asset);
  }));

  routes.post(`${BOARD}/edits`, (c) => handle(c, async () => {
    const { value, bytes } = await readJson(c);
    const edit = WhiteboardEditRequest.parse(value);
    const now = options.now?.() ?? new Date();
    const saved = await withBoardScope(options, c, async (transaction, scope, _canEdit, actorId) => {
      const board = await readBoard(transaction, scope.resource_id);
      async function apply(input: WhiteboardSceneSave) {
        if (input.id !== scope.resource_id) throw missing();
        if (input.createName !== undefined || input.expectedRevision === input.revision) throw new SyntaxError("Invalid board edit");
        // Decode bounded metadata for one image at a time before any scene or asset write.
        for (const file of input.files) await inspectImage(file.dataUrl);
        const result = await saveWhiteboardScene({
          raw: (query, parameters) => transaction.executeQuery(CompiledQuery.raw(query, parameters)),
        }, input);
        if (!result.ok) throw new CollaborationRepositoryError("conflict", "Whiteboard revision changed");
        const changed = board.revision !== input.revision;
        if (changed) await appendMutationRecords(transaction, {
          scope, actorId, action: "whiteboard.scene_changed", recipients: [], discoveryState: "accepted",
          publishDirectory: false, now: now.toISOString(),
        });
        return { revision: input.revision, changed };
      }
      const result = edit.action === "save" ? await apply(edit.input)
        : await handleWhiteboardEditStage(transaction, scope.id, actorId, edit, now, apply);
      return { id: scope.id, ...result };
    }, bytes);
    if (saved.changed) await notifyScope(options, saved.id);
    return c.json({ ok: true, revision: saved.revision, received: "received" in saved ? saved.received : undefined });
  }));
}
