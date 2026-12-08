/**
 * Skeleton thumbnails for the office home cards (spec 2788 HOME-4), built by
 * the engine on its own threads and cached per file version. A thumbnail
 * carries no text. No lock is taken: a thumbnail reads one version of a file
 * and a later change only changes the cache key.
 */
import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { OfficeThumbnailSchema, type OfficeThumbnail } from "@matrix-os/contracts/office-home";
import { AppFileError } from "../../app-files/errors.js";
import { resolveExistingAppFilePath } from "../../app-files/paths.js";
import { OfficeDeadline } from "../deadline.js";
import { sharedOfficeEngine, type OfficeEngine } from "../engine-pool.js";
import { OfficeHomeError } from "./errors.js";

export const OFFICE_THUMBNAIL_CACHE_MAX = 256;
export const OFFICE_THUMBNAIL_TTL_MS = 60 * 60_000;
export const OFFICE_THUMBNAIL_TIMEOUT_MS = 5_000;
export const OFFICE_THUMBNAIL_MAX_FILE_BYTES = 10 * 1024 * 1024;

const DOCUMENT_EXTENSIONS = new Set([".docx"]);
const SHEET_EXTENSIONS = new Set([".xlsx", ".xlsm", ".csv"]);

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

export type OfficeThumbnailer = (path: string) => Promise<OfficeThumbnail>;

export function createOfficeThumbnailer(options: OfficeThumbnailerOptions): OfficeThumbnailer & { cache: OfficeThumbnailCache } {
  const cache = options.cache ?? new OfficeThumbnailCache();
  const engine = () => options.engine ?? sharedOfficeEngine();
  const timeoutMs = options.timeoutMs ?? OFFICE_THUMBNAIL_TIMEOUT_MS;
  const thumbnailer = async (path: string): Promise<OfficeThumbnail> => {
    const extension = extname(path).toLowerCase();
    const kind = DOCUMENT_EXTENSIONS.has(extension) ? "document" : SHEET_EXTENSIONS.has(extension) ? "sheet" : null;
    if (!kind) throw new OfficeHomeError("invalid_request");
    let absolute: string;
    try { absolute = await resolveExistingAppFilePath(options.homePath, path); }
    catch (error: unknown) {
      if (error instanceof AppFileError) throw new OfficeHomeError(error.code === "forbidden" ? "forbidden" : "not_found");
      throw error;
    }
    const info = await stat(absolute, { bigint: true });
    if (!info.isFile()) throw new OfficeHomeError("not_found");
    if (info.size > BigInt(OFFICE_THUMBNAIL_MAX_FILE_BYTES)) throw new OfficeHomeError("too_large");
    const key = `${path}\u0000${info.mtimeNs}\u0000${info.size}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const bytes = new Uint8Array(await readFile(absolute));
    const deadline = OfficeDeadline.after(timeoutMs);
    let raw: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const run = kind === "document"
        ? engine().run("documentThumbnail", { bytes }, { deadline })
        : engine().run("sheetThumbnail", { path, bytes }, { deadline });
      // The caller waits at most `timeoutMs`; a run that outlives it finishes on its thread and is dropped.
      const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("thumbnail deadline")), timeoutMs); });
      run.catch((error: unknown) => { if (deadline.remainingMs() <= 0) console.warn("[office-home] late thumbnail failed", error instanceof Error ? error.name : "UnknownError"); });
      raw = await Promise.race([run, expired]);
    } catch (error: unknown) {
      console.warn("[office-home] thumbnail failed", error instanceof Error ? error.name : "UnknownError");
      throw new OfficeHomeError("unavailable");
    } finally {
      clearTimeout(timer);
    }
    const parsed = OfficeThumbnailSchema.safeParse(raw);
    if (!parsed.success) throw new OfficeHomeError("internal");
    cache.set(key, parsed.data);
    return parsed.data;
  };
  return Object.assign(thumbnailer, { cache });
}
