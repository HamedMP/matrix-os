import { z } from "zod/v4";
import type { AppDb } from "./app-db.js";

const ASSET_LIMIT = 32;
const ElementId = z.string().min(1).max(128);
const AssetId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const Revision = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);

export const WhiteboardSceneSaveSchema = z.strictObject({
  id: z.uuid(),
  expectedRevision: Revision.nullable(),
  createName: z.string().trim().min(1).max(120).optional(),
  revision: Revision,
  scene: z.strictObject({
    version: z.literal(2),
    background: z.string().max(32),
    elements: z.array(z.looseObject({
      id: ElementId,
      type: z.string().min(1).max(40),
      isDeleted: z.boolean().optional(),
      fileId: AssetId.nullable().optional(),
    })).max(5000),
  }),
  files: z.array(z.strictObject({
    id: AssetId,
    dataUrl: z.string().max(800_000).regex(/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/).refine(matchesRasterHeader),
  })).max(ASSET_LIMIT),
}).refine((value) => {
  const needed = fileIds(value.scene.elements);
  const supplied = new Set(value.files.map((file) => file.id));
  return (value.createName === undefined || value.expectedRevision === null)
    && needed.size <= ASSET_LIMIT && supplied.size === value.files.length
    && value.files.every((file) => needed.has(file.id));
});

function matchesRasterHeader(value: string): boolean {
  const separator = value.indexOf(",");
  const mime = value.slice(5, separator).split(";")[0];
  const header = Buffer.from(value.slice(separator + 1, separator + 25), "base64");
  switch (mime) {
    case "image/png": return header.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "image/jpeg": return header.subarray(0, 3).toString("hex") === "ffd8ff";
    case "image/webp": return header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WEBP";
    case "image/gif": return /^GIF8[79]a$/.test(header.toString("ascii", 0, 6));
    default: return false;
  }
}

export type WhiteboardSceneSave = z.infer<typeof WhiteboardSceneSaveSchema>;

function fileIds(elements: WhiteboardSceneSave["scene"]["elements"]): Set<string> {
  const ids = new Set<string>();
  for (const element of elements) {
    if (element.type === "image" && !element.isDeleted && element.fileId) ids.add(element.fileId);
  }
  return ids;
}

export async function saveWhiteboardScene(db: Pick<AppDb, "raw">, input: WhiteboardSceneSave): Promise<{ ok: boolean }> {
  const needed = [...fileIds(input.scene.elements)];
  const create = input.createName !== undefined;
  const missingAsset = `SELECT 1 FROM unnest($6::text[]) AS needed(file_id)
    WHERE NOT EXISTS (SELECT 1 FROM staged WHERE staged.id = needed.file_id)`;
  const mutation = create
    ? `INSERT INTO whiteboard.scenes (id, name, doc, revision)
       SELECT $1::uuid, $7::text, $2::jsonb, $3::jsonb
       WHERE $4::jsonb IS NULL AND NOT EXISTS (${missingAsset})
       ON CONFLICT (id) DO NOTHING RETURNING id`
    : `UPDATE whiteboard.scenes SET doc = $2::jsonb, revision = $3::jsonb, updated_at = now()
       WHERE id = $1::uuid AND revision IS NOT DISTINCT FROM $4::jsonb
         AND NOT EXISTS (
           ${missingAsset} AND NOT EXISTS (
             SELECT 1 FROM whiteboard.assets
             WHERE board_id = $1::uuid AND file_id = needed.file_id
           )
         )
       RETURNING id`;
  // Only the winning revision may add or remove assets. All effects of the
  // data-modifying CTE commit together, including under concurrent saves.
  const result = await db.raw(
    `WITH staged AS (
       SELECT f.id, f."dataUrl"
       FROM jsonb_to_recordset($5::jsonb) AS f(id text, "dataUrl" text)
     ), saved AS (
       ${mutation}
     ), stored AS (
       INSERT INTO whiteboard.assets (board_id, asset_key, file_id, data_url)
       SELECT saved.id, saved.id::text || ':' || staged.id, staged.id, staged."dataUrl"
       FROM saved CROSS JOIN staged
       ON CONFLICT (asset_key) DO NOTHING
     ), pruned AS (
       DELETE FROM whiteboard.assets
       USING saved WHERE board_id = saved.id AND NOT (file_id = ANY($6::text[]))
     )
     SELECT id FROM saved
     UNION
     SELECT id FROM whiteboard.scenes WHERE id = $1::uuid AND revision = $3::jsonb AND doc = $2::jsonb`,
    [
      input.id, JSON.stringify(input.scene), JSON.stringify({ token: input.revision }),
      input.expectedRevision === null ? null : JSON.stringify({ token: input.expectedRevision }),
      JSON.stringify(input.files), needed,
      ...(create ? [input.createName] : []),
    ],
  );
  return { ok: result.rows.length === 1 };
}

export async function deleteWhiteboardScene(db: AppDb, id: string): Promise<void> {
  await db.transaction(async (transaction) => {
    // Deleting the board first waits for a concurrent commit. The next
    // statement's snapshot includes any assets added by that commit.
    const deleted = await transaction.raw("DELETE FROM whiteboard.scenes WHERE id = $1::uuid RETURNING id", [id]);
    if (deleted.rows.length === 1) {
      await transaction.raw("DELETE FROM whiteboard.assets WHERE board_id = $1::uuid", [id]);
    }
  });
}
