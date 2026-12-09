import { realpath } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { z } from "zod/v4";
import { MAX_APP_MANIFEST_BYTES } from "../app-runtime/app-index.js";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { trashOriginalPath } from "../trash.js";
import { installRecordPath, MAX_INSTALL_RECORD_BYTES, pathExists } from "./community-installer.js";
import { quarantinedListings } from "./kill-list.js";

/**
 * A Matrix Store app's code (HTML, script, SVG) runs only behind /apps/<slug>/, inside the app
 * document isolation and the kill-list guard. The owner-file routes can return the same bytes
 * (the installer puts them under the owner's apps/ tree). This is the decision those routes ask
 * for before they answer: served as the owner's file, served inert, or refused.
 *
 * Whether a file is Store code is decided from what the gateway wrote, never from the request:
 * - the install record the Store keeps outside the app folder (data/store-installs/<slug>.json),
 * - the provenance the installer stamps into the app's manifest (installed_from.store), which
 *   travels with the folder into Trash or a copy,
 * - the private folder an install is staged in (data/store-staging/installs).
 * A Made by Matrix app (a record without file hashes, no Store provenance) is the gallery's and
 * stays an owner file. Files that are not code (JSON, images, text) are never changed.
 */
export type StoreServedPolicy =
  /** The listing is on the kill list: nothing of its code is returned. */
  | { blocked: true }
  /** Returned, with these headers over the route's own: a download the browser will not run. */
  | { blocked: false; headers: Record<string, string> };

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CODE_EXTENSIONS = new Set([".html", ".htm", ".xhtml", ".xht", ".shtml", ".svg", ".svgz", ".js", ".mjs", ".cjs", ".xml", ".xsl", ".xslt"]);
const CODE_TYPE = /^\s*(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|(?:text|application)\/(?:javascript|ecmascript|x-javascript|xml)|application\/xslt\+xml)\b/i;
const SVG_TYPE = /^\s*image\/svg\+xml\b/i;
/** How many folders above a file are searched for a Store manifest. */
const MAX_MANIFEST_DEPTH = 24;

const RecordSchema = z.object({ listingId: z.string().min(1).max(96), files: z.record(z.string(), z.string()).optional() });
const ProvenanceSchema = z.object({ installed_from: z.object({ store: z.object({ listingId: z.string().max(96).optional() }) }) });

const INERT_HEADERS: Readonly<Record<string, string>> = {
  "Content-Disposition": "attachment",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'",
  // Never from a cache: the kill list decides again on every request.
  "Cache-Control": "private, no-store",
};

/** The browser could run this as a document, a script or a worker. */
function isCode(path: string, contentType: string | undefined): boolean {
  return CODE_EXTENSIONS.has(extname(path).toLowerCase()) || (contentType !== undefined && CODE_TYPE.test(contentType));
}

type Origin = {
  /** Store code (a community install's files). */
  store: boolean;
  /** The listings the gateway's records name for it. */
  listingIds: string[];
  /** A record exists and cannot be read: its listing is unknown. */
  unknownListing: boolean;
};

async function canonical(path: string): Promise<string> {
  try { return await realpath(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(path);
    throw error;
  }
}

/** What the install record of `slug` says about files that are, or were, under apps/<slug>. */
async function addRecord(homePath: string, slug: string, origin: Origin): Promise<void> {
  if (!SLUG.test(slug)) return;
  const path = installRecordPath(homePath, slug);
  if (!await pathExists(path)) return;
  const record = RecordSchema.safeParse((await readBoundedJsonFileWithIdentity(path, MAX_INSTALL_RECORD_BYTES))?.value);
  if (!record.success) {
    // Fail closed: a record nobody can read still marks the folder as the Store's.
    origin.store = true;
    origin.unknownListing = true;
    return;
  }
  origin.listingIds.push(record.data.listingId);
  // Only a community install records its files; a Made by Matrix record has none.
  if (Object.keys(record.data.files ?? {}).length > 0) origin.store = true;
}

async function originOf(homePath: string, absolutePath: string): Promise<Origin | null> {
  const home = await canonical(homePath);
  const file = await canonical(absolutePath);
  const rel = relative(home, file);
  if (rel === "" || rel.startsWith("..") || resolve(home, rel) !== file) return null;
  const segments = rel.split(sep);
  const origin: Origin = { store: false, listingIds: [], unknownListing: false };

  if (segments[0] === "data" && segments[1] === "store-staging" && segments[2] === "installs") origin.store = true;
  if (segments[0] === "apps" && segments.length >= 3) await addRecord(home, segments[1]!, origin);
  if (segments[0] === ".trash" && segments.length >= 3) {
    // Trash keeps where each entry came from: an app folder, or something inside one. Asked for
    // this one entry: listing Trash would stat every item in it, for every file read.
    const from = (await trashOriginalPath(home, `.trash/${segments[1]}`))?.replace(/^\/+/, "").split("/");
    if (from && from[0] === "apps" && from[1]) await addRecord(home, from[1], origin);
  }
  // The manifest the installer stamped, in any folder above the file (inside the home).
  let dir = dirname(file);
  for (let depth = 0; depth < MAX_MANIFEST_DEPTH && dir !== home && dir.startsWith(home + sep); depth += 1) {
    const manifest = await readBoundedJsonFileWithIdentity(join(dir, "matrix.json"), MAX_APP_MANIFEST_BYTES);
    const claimed = ProvenanceSchema.safeParse(manifest?.value);
    if (claimed.success) {
      origin.store = true;
      const listingId = claimed.data.installed_from.store.listingId;
      if (listingId) origin.listingIds.push(listingId);
    }
    dir = dirname(dir);
  }
  return origin;
}

/**
 * The policy for returning the file at `absolutePath` (already resolved inside the caller's own
 * boundary) with `contentType`. null: not Store code, the route answers as it always did.
 * It never throws: when the records cannot be read, code is served inert.
 */
export async function storeServedFilePolicy(homePath: string, absolutePath: string, contentType?: string): Promise<StoreServedPolicy | null> {
  if (!isCode(absolutePath, contentType)) return null;
  const inert: StoreServedPolicy = {
    blocked: false,
    headers: {
      ...INERT_HEADERS,
      // An SVG keeps its type so the owner still sees it as an image, where it cannot run.
      ...(extname(absolutePath).toLowerCase() === ".svg" && (contentType === undefined || SVG_TYPE.test(contentType)) ? { "Content-Type": "image/svg+xml" } : { "Content-Type": "text/plain; charset=utf-8" }),
    },
  };
  try {
    const origin = await originOf(homePath, absolutePath);
    if (!origin) return null;
    if (origin.listingIds.length > 0 || origin.unknownListing) {
      const quarantined = await quarantinedListings(homePath);
      // With a list in force, an app whose listing cannot be read is not shown to be off it.
      if (origin.listingIds.some(id => quarantined.has(id)) || (origin.unknownListing && quarantined.size > 0)) return { blocked: true };
    }
    return origin.store ? inert : null;
  } catch (error) {
    console.warn("[store] served-file check failed", error instanceof Error ? error.name : "UnknownError");
    return inert;
  }
}

/** Markup a browser runs as a document when it is opened: HTML, SVG and the XML family. */
const MARKUP_EXTENSIONS = new Set([".html", ".htm", ".xhtml", ".xht", ".shtml", ".svg", ".svgz", ".xml", ".xsl", ".xslt"]);
const MARKUP_TYPE = /^\s*(?:text\/html|(?:text|application)\/xml|[a-z]+\/[a-z0-9.-]+\+xml)\s*(?:;|$)/i;
const PAGE_TYPE = /^\s*text\/html\s*(?:;|$)/i;
/**
 * On GET /files/<page>: "1" says this HTML page is the owner's own, not Matrix Store code. The
 * answer is as inert as any other (plain text under a scriptless sandbox); the header gives a
 * browser nothing to run. The shell reads it before it puts a legacy file app's text into its
 * sandboxed srcdoc app frame, so Store code is never run from a file route that way either.
 */
export const OWNER_PAGE_HEADER = "X-Matrix-Owner-Page";

/**
 * The policy every owner-file route asks for before it returns a file's bytes.
 *
 * Provenance cannot follow every byte (one file copied out of a Store app carries no record), so
 * markup is inert, whoever wrote it and whatever asked for it: plain text (an SVG stays an image)
 * that the browser may not sniff, under a scriptless sandbox with nothing to load. No request
 * header changes that (a frame load says a frame asked, not that the shell did). Running a page
 * is left to the app runtime (/apps/<slug>/) and to the shell, which reads a legacy file app's
 * text from /files/ and runs it in its own sandboxed srcdoc frame. `ownerPage` (that route only)
 * marks the owner's own HTML page for it; never SVG or XML, and never Store code.
 */
export async function ownerFileServedPolicy(
  homePath: string,
  absolutePath: string,
  contentType?: string,
  options: { ownerPage?: boolean } = {},
): Promise<StoreServedPolicy | null> {
  const store = await storeServedFilePolicy(homePath, absolutePath, contentType);
  if (store) return store;
  const extension = extname(absolutePath).toLowerCase();
  if (!MARKUP_EXTENSIONS.has(extension) && !(contentType !== undefined && MARKUP_TYPE.test(contentType))) return null;
  const svg = extension === ".svg" && (contentType === undefined || SVG_TYPE.test(contentType));
  return {
    blocked: false,
    headers: {
      ...(options.ownerPage && contentType !== undefined && PAGE_TYPE.test(contentType) ? { [OWNER_PAGE_HEADER]: "1" } : {}),
      // Not a download: the owner opening their own file sees its source (or the still SVG).
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": INERT_HEADERS["Content-Security-Policy"]!,
      // An SVG keeps its type (an image tag still shows it, and cannot run it); the route keeps its cache policy.
      "Content-Type": svg ? "image/svg+xml" : "text/plain; charset=utf-8",
    },
  };
}

/** The answer for code of a quarantined listing. The owner's data is untouched. */
export function storeQuarantinedFileResponse(): Response {
  return new Response("Removed from the Matrix Store for safety. Your data is kept.", {
    status: 403,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}
