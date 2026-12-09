/**
 * Skeleton thumbnails for the office home cards (spec 2788 HOME-4), built by
 * the engine on its own threads and cached per file version. A thumbnail
 * carries no text. No lock is taken: a thumbnail reads one version of a file
 * and a later change only changes the cache key.
 */
import { lstat } from "node:fs/promises";
import { extname } from "node:path";
import { OfficeThumbnailSchema, type OfficeThumbnail } from "@matrix-os/contracts/office-home";
import { AppFileError, errnoCode } from "../../app-files/errors.js";
import { resolveExistingAppFilePath } from "../../app-files/paths.js";
import { readBoundedAppFile } from "../../app-files/read-ops.js";
import { OfficeDeadline } from "../deadline.js";
import { sharedOfficeEngine, type OfficeEngine } from "../engine-pool.js";
import { OfficeHomeError } from "./errors.js";
import { withinOfficeHomeDeadline } from "./request-deadline.js";

export const OFFICE_THUMBNAIL_CACHE_MAX = 256;
export const OFFICE_THUMBNAIL_TTL_MS = 60 * 60_000;
export const OFFICE_THUMBNAIL_TIMEOUT_MS = 5_000;
export const OFFICE_THUMBNAIL_MAX_FILE_BYTES = 10 * 1024 * 1024;

const DOCUMENT_EXTENSIONS = new Set([".docx"]);
const SHEET_EXTENSIONS = new Set([".xlsx", ".xlsm", ".csv"]);

const versionKey = (path: string, file: { mtimeNs: bigint; size: bigint }) => `${path}\u0000${file.mtimeNs}\u0000${file.size}`;

/** LRU of at most {@link OFFICE_THUMBNAIL_CACHE_MAX} entries, each valid for {@link OFFICE_THUMBNAIL_TTL_MS}. */
export class OfficeThumbnailCache {
  private readonly entries = new Map<string, { at: number; value: OfficeThumbnail }>();

  constructor(
    private readonly max = OFFICE_THUMBNAIL_CACHE_MAX,
    private readonly ttlMs = OFFICE_THUMBNAIL_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): OfficeThumbnail | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    this.entries.delete(key);
    if (this.now() - entry.at > this.ttlMs) return null;
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: OfficeThumbnail): void {
    this.entries.delete(key);
    this.entries.set(key, { at: this.now(), value });
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as string);
  }

  get size(): number { return this.entries.size; }

  /** Called on gateway shutdown. */
  clear(): void { this.entries.clear(); }
}

export interface OfficeThumbnailerOptions {
  homePath: string;
  engine?: OfficeEngine;
  cache?: OfficeThumbnailCache;
  timeoutMs?: number;
}

export type OfficeThumbnailer = (path: string, deadline?: OfficeDeadline) => Promise<OfficeThumbnail>;

export function createOfficeThumbnailer(options: OfficeThumbnailerOptions): OfficeThumbnailer & { cache: OfficeThumbnailCache } {
  const cache = options.cache ?? new OfficeThumbnailCache();
  const engine = () => options.engine ?? sharedOfficeEngine();
  const timeoutMs = options.timeoutMs ?? OFFICE_THUMBNAIL_TIMEOUT_MS;
  const thumbnailer = async (path: string, deadline = OfficeDeadline.after(timeoutMs)): Promise<OfficeThumbnail> => {
    const extension = extname(path).toLowerCase();
    const kind = DOCUMENT_EXTENSIONS.has(extension) ? "document" : SHEET_EXTENSIONS.has(extension) ? "sheet" : null;
    if (!kind) throw new OfficeHomeError("invalid_request");
    const checkDeadline = () => {
      if (deadline.remainingMs() <= 0) throw new OfficeHomeError("unavailable");
    };
    const build = async (): Promise<OfficeThumbnail> => {
      const absolute = await resolveExistingAppFilePath(options.homePath, path);
      // A warm card is answered from the file's version alone (no follow, no read); only a
      // miss reads the bytes, through one descriptor whose own version is the one cached.
      const seen = await lstat(absolute, { bigint: true });
      checkDeadline();
      const warm = seen.isFile() ? cache.get(versionKey(path, seen)) : null;
      if (warm) return warm;
      const { bytes, metadata } = await readBoundedAppFile(absolute, OFFICE_THUMBNAIL_MAX_FILE_BYTES, checkDeadline);
      checkDeadline();
      const key = versionKey(path, metadata);
      const cached = cache.get(key);
      if (cached) return cached;
      const raw = kind === "document"
        ? await engine().run("documentThumbnail", { bytes }, { deadline })
        : await engine().run("sheetThumbnail", { path, bytes }, { deadline });
      checkDeadline();
      const parsed = OfficeThumbnailSchema.safeParse(raw);
      if (!parsed.success) throw new OfficeHomeError("internal");
      cache.set(key, parsed.data);
      return parsed.data;
    };

    try {
      // Filesystem calls already in progress may settle later. They still close their descriptor,
      // and the deadline checks prevent a late read from reaching the engine or cache.
      return await withinOfficeHomeDeadline(deadline, build);
    } catch (error: unknown) {
      if (error instanceof OfficeHomeError) throw error;
      if (error instanceof AppFileError) {
        const { code } = error;
        throw new OfficeHomeError(code === "invalid_request" || code === "version_conflict" ? "not_found" : code);
      }
      const code = errnoCode(error);
      if (code === "ENOENT" || code === "ELOOP") throw new OfficeHomeError("not_found");
      console.warn("[office-home] thumbnail failed", error instanceof Error ? error.name : "UnknownError");
      throw new OfficeHomeError("unavailable");
    }
  };
  return Object.assign(thumbnailer, { cache });
}
