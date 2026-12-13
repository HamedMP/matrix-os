import { constants } from "node:fs";
import { rename, unlink } from "node:fs/promises";
import { z } from "zod/v4";
import { GalleryError, GalleryFileError, isFsError, type PinnedDirectory } from "./pinned-directory.js";

/**
 * The gallery's own record of the starters it installed: data/app-gallery-installs/<id>.json.
 * It is what makes a folder under a starter's name the bundled starter. An app's manifest cannot
 * say so about itself, and neither the owner file API nor an app's file access reaches this folder.
 */
export const GALLERY_INSTALL_RECORDS = "app-gallery-installs";
const MAX_RECORD_BYTES = 512;
const IdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const RecordSchema = z.discriminatedUnion("state", [
  /**
   * Written right before the manifest is published. `dev`/`ino` identify the folder it was written
   * for: a stop before the manifest leaves that folder recognisable as the gallery's own
   * unfinished copy. Records from before this was kept have neither.
   */
  z.strictObject({ id: IdSchema, state: z.literal("installed"), at: z.iso.datetime(), dev: z.number().int().min(0).optional(), ino: z.number().int().min(0).optional() }),
  /**
   * A copy is under way, or stopped before its manifest. `dev`/`ino` identify the folder the
   * gallery created for it; they are missing only between writing this record and that mkdir.
   */
  z.strictObject({ id: IdSchema, state: z.literal("copying"), at: z.iso.datetime(), dev: z.number().int().min(0).optional(), ino: z.number().int().min(0).optional() }),
]);
export type GalleryInstallRecord = z.infer<typeof RecordSchema>;

function missing(error: unknown): boolean {
  return ["ENOENT", "ENOTDIR", "ELOOP"].some(code => isFsError(error, code));
}

async function recordsDirectory(owner: PinnedDirectory, create: boolean): Promise<PinnedDirectory | null> {
  let data: PinnedDirectory;
  try { data = create ? await owner.ensureChild("data") : await owner.child("data"); }
  catch (error) { if (!create && missing(error)) return null; throw error; }
  try {
    let records: PinnedDirectory;
    try { records = create ? await data.ensureChild(GALLERY_INSTALL_RECORDS) : await data.child(GALLERY_INSTALL_RECORDS); }
    catch (error) { if (!create && missing(error)) return null; throw error; }
    if (await records.isPrivate()) return records;
    await records.close();
    // A folder someone else can write is not the gallery's word.
    if (create) throw new GalleryError(503, "Invalid starter record permissions");
    return null;
  } finally { await data.close(); }
}

/** Callers hold withOwnerFileMutation(home): one writer, so one temporary name is enough. */
export async function writeGalleryInstallRecord(owner: PinnedDirectory, record: GalleryInstallRecord): Promise<void> {
  const records = (await recordsDirectory(owner, true))!;
  try {
    const name = `${record.id}.json`;
    const temporary = `${records.path}/${name}.tmp`;
    try { await unlink(temporary); }
    catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
    const handle = await records.openFile(`${name}.tmp`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    let renamed = false;
    try {
      try { await handle.writeFile(JSON.stringify(RecordSchema.parse(record))); }
      finally { await handle.close(); }
      await rename(temporary, `${records.path}/${name}`);
      renamed = true;
    } finally {
      if (!renamed) await unlink(temporary).catch((error: unknown) => console.warn("[app-gallery] starter record temporary file not removed", error instanceof Error ? error.name : "UnknownError"));
    }
  } finally { await records.close(); }
}

/** null: no record, or nothing that can be read as one. */
export async function readGalleryInstallRecord(owner: PinnedDirectory, id: string): Promise<GalleryInstallRecord | null> {
  const records = await recordsDirectory(owner, false);
  if (!records) return null;
  try {
    const parsed = RecordSchema.safeParse(JSON.parse((await records.readFile(`${id}.json`, MAX_RECORD_BYTES, { singleLink: true })).toString("utf8")));
    return parsed.success && parsed.data.id === id ? parsed.data : null;
  } catch (error) {
    if (missing(error) || error instanceof GalleryFileError || error instanceof SyntaxError) return null;
    throw error;
  } finally { await records.close(); }
}

export async function removeGalleryInstallRecord(owner: PinnedDirectory, id: string): Promise<void> {
  const records = await recordsDirectory(owner, false);
  if (!records) return;
  try { await unlink(`${records.path}/${id}.json`); }
  catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
  finally { await records.close(); }
}
