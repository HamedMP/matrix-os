/**
 * The office home service (spec 2788 §5): lists and changes the Recent and
 * Pinned rows of one owner. `list` is read-only: it checks each returned path
 * with an async `stat` (at most 8 at once) and reports gone files as
 * `missing` per response, never writing that state back.
 *
 * `missing` and `not_found` mean a confirmed absence. A home that cannot be
 * reached fails the request with `unavailable` (retryable) instead of marking
 * its files missing, and a single file whose state cannot be read is not
 * marked missing either.
 */
import { stat } from "node:fs/promises";
import {
  OFFICE_HOME_LIST_TIMEOUT_MS, OFFICE_HOME_TIMEOUT_MS,
  type OfficeActor, type OfficeAnchor, type OfficeApp, type OfficeHomeChangedEvent, type OfficeHomeCounts,
  type OfficeHomeItem, type OfficeHomeListResponse, type OfficeHomeTouchIntent, type OfficeHomeView, type OfficeSource, type OfficeThumbnail,
} from "@matrix-os/contracts/office-home";
import { AppFileError, errnoCode } from "../../app-files/errors.js";
import { resolveExistingAppFilePath } from "../../app-files/paths.js";
import { isLexicallyDeniedFileApiPath, resolveWithinHome } from "../../path-security.js";
import { decodeOfficeHomeCursor, encodeOfficeHomeCursor } from "./cursor.js";
import { OfficeHomeError } from "./errors.js";
import type { OfficeHomeRecord, OfficeHomeRepository } from "./repository.js";
import { OfficeDeadline } from "../deadline.js";
import { withinOfficeHomeDeadline } from "./request-deadline.js";
import type { OfficeThumbnailer } from "./thumbnail.js";

const STAT_CONCURRENCY = 8;

type OfficeFileState = "ok" | "missing" | "forbidden" | "unknown";

/**
 * The card state `list` reports for each file state. The contract has `ok` and
 * `missing` only, and no state is stored between responses. A refused path
 * cannot be opened by the apps, so its card is `missing` like a gone file. A
 * file whose state could not be read is not confirmed gone, so its card stays
 * `ok`: opening it reports the real failure.
 */
const LISTED_STATE: Record<OfficeFileState, OfficeHomeItem["state"]> = {
  ok: "ok", missing: "missing", forbidden: "missing", unknown: "ok",
};

export interface OfficeHomeServiceOptions {
  homePath: string;
  repository: OfficeHomeRepository;
  /** Called after a write commits; never inside a transaction. A throwing listener is logged, not propagated. */
  publish?: (event: OfficeHomeChangedEvent) => void;
  clock?: () => Date;
  listTimeoutMs?: number;
  /** Builds a card thumbnail; without it thumbnails are `unavailable` and cards show a plain page. */
  thumbnail?: OfficeThumbnailer;
}

export interface OfficeHomeListInput { app: OfficeApp; view: OfficeHomeView; source?: OfficeSource | undefined; cursor?: string | undefined; limit: number }

export interface OfficeHomeTouchInput {
  app: OfficeApp;
  path: string;
  source: OfficeSource;
  anchor?: OfficeAnchor | undefined;
  intent?: OfficeHomeTouchIntent | undefined;
  edited?: boolean | undefined;
  /** When the edit was written (ISO), from the file write metadata. The repository clamps it to now. */
  editedAt?: string | undefined;
  /** Who edited (a `save`, or an edited `open`); the owner when omitted. Never taken from a request. */
  by?: OfficeActor | undefined;
}

async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Serialized UTF-8 bytes the items of one list reply may take. Both bridge
 * adapters refuse a reply over `OFFICE_HOME_REPLY_MAX_BYTES` (262,144), and a
 * path of 4,096 characters can take 24 KB once JSON-escaped, so a page is cut
 * by bytes as well as by rows. The rest is room for the reply's other fields.
 */
export const OFFICE_HOME_LIST_ITEMS_MAX_BYTES = 200 * 1024;

/** The leading rows whose items fit the reply; always at least one, so a list always advances. */
function withinListReply(records: readonly OfficeHomeRecord[]): readonly OfficeHomeRecord[] {
  let bytes = 0;
  for (let index = 0; index < records.length; index++) {
    // Sized with the longer state, plus the comma between items.
    bytes += Buffer.byteLength(JSON.stringify(withState(records[index] as OfficeHomeRecord, "missing"))) + 1;
    if (bytes > OFFICE_HOME_LIST_ITEMS_MAX_BYTES && index > 0) return records.slice(0, index);
  }
  return records;
}

export class OfficeHomeService {
  private readonly clock: () => Date;
  private readonly listTimeoutMs: number;

  constructor(private readonly options: OfficeHomeServiceOptions) {
    this.clock = options.clock ?? (() => new Date());
    this.listTimeoutMs = options.listTimeoutMs ?? OFFICE_HOME_LIST_TIMEOUT_MS;
  }

  listDeadline(): OfficeDeadline {
    return OfficeDeadline.after(this.listTimeoutMs);
  }

  /**
   * The deadline of a write (touch, pin, remove, restore, import). The
   * repository gets it too: it starts no write and commits none once it has
   * passed, and bounds every statement in the database.
   */
  writeDeadline(): OfficeDeadline {
    return OfficeDeadline.after(OFFICE_HOME_TIMEOUT_MS);
  }

  async list(ownerId: string, input: OfficeHomeListInput, deadline = this.listDeadline()): Promise<OfficeHomeListResponse> {
    // Shared with me, Org and Trash come from WS-11 and WS-9 (plan layer O4).
    // Until those sources exist the views are unavailable and their counts
    // unknown, never an empty success.
    if (input.view !== "recent" && input.view !== "pinned") throw new OfficeHomeError("unavailable");
    const after = input.cursor ? decodeOfficeHomeCursor(input.cursor) : undefined;
    return withinOfficeHomeDeadline(deadline, async () => {
      // The rows and the pin state come from one statement, so they describe the same instant.
      const [page] = await Promise.all([
        this.options.repository.page(ownerId, input.app, input.view as "recent" | "pinned", { limit: input.limit, ...(after ? { after } : {}), ...(input.source ? { source: input.source } : {}) }),
        this.requireHome(),
      ]);
      const pinned = page.pins;
      // Only as many rows as fit the reply: the next page starts right after the last one kept.
      const records = withinListReply(page.records);
      const tail = records.length < page.records.length ? records.at(-1) : undefined;
      const last = tail ? { at: (input.view === "pinned" ? tail.pinnedAt : tail.lastOpenedAt) as string, id: tail.id } : page.last;
      const checked = await mapLimited(records, STAT_CONCURRENCY, async (record) => {
        if (deadline.remainingMs() <= 0) throw new OfficeHomeError("unavailable");
        return { record, file: await this.fileState(record.path) };
      });
      // A home that went away while its files were checked makes each of them look gone.
      if (checked.some(({ file }) => file.state !== "ok")) await this.requireHome();
      const unknown = checked.filter(({ file }) => file.state === "unknown");
      if (unknown.length > 0) console.warn("[office-home] file state unknown", { files: unknown.length, reason: unknown[0]?.file.reason });
      const items = checked.map(({ record, file }) => withState(record, LISTED_STATE[file.state]));
      const counts: OfficeHomeCounts = { pinned: pinned.count, shared: null, org: null, trash: null };
      return { items, nextCursor: last ? encodeOfficeHomeCursor(last) : null, counts, pinsVersion: pinned.version, asOf: this.clock().toISOString() };
    });
  }

  /**
   * Records an open (the default), a save, or where the owner left the file;
   * see `OfficeHomeTouchIntentSchema`. The file must be there: `not_found` only
   * when it is confirmed gone, `unavailable` when that cannot be told.
   */
  async touch(ownerId: string, input: OfficeHomeTouchInput, deadline = this.writeDeadline()): Promise<OfficeHomeItem> {
    return withinOfficeHomeDeadline(deadline, () => this.recordTouch(ownerId, input, deadline));
  }

  private async recordTouch(ownerId: string, input: OfficeHomeTouchInput, deadline: OfficeDeadline): Promise<OfficeHomeItem> {
    await this.requireHome();
    const file = await this.fileState(input.path);
    if (file.state === "forbidden") throw new OfficeHomeError("forbidden");
    if (file.state === "unknown") {
      console.warn("[office-home] file state unknown", { files: 1, reason: file.reason });
      throw new OfficeHomeError("unavailable");
    }
    if (file.state === "missing") {
      // Gone only if the home is still there to say so.
      await this.requireHome();
      throw new OfficeHomeError("not_found");
    }
    const { editedAt, ...rest } = input;
    const record = await this.options.repository.touch({ ownerId, ...rest, ...(editedAt ? { editedAt: new Date(editedAt) } : {}) }, deadline);
    this.changed(input.app, record.revision);
    return withState(record, "ok");
  }

  async pin(ownerId: string, input: { app: OfficeApp; id: string; pinned: boolean; baseRevision: number }, deadline = this.writeDeadline()): Promise<OfficeHomeItem> {
    return withinOfficeHomeDeadline(deadline, async () => {
      const record = await this.options.repository.pin(ownerId, input.app, input.id, input.pinned, input.baseRevision, deadline);
      this.changed(input.app, record.revision);
      return withState(record, "ok");
    });
  }

  /** With `opId`, a removal asked again answers what the first attempt committed (see the repository). */
  async remove(ownerId: string, input: { app: OfficeApp; id: string; baseRevision: number; opId?: string | undefined }, deadline = this.writeDeadline()): Promise<{ removed: true; revision: number }> {
    return withinOfficeHomeDeadline(deadline, async () => {
      const revision = await this.options.repository.remove(ownerId, input.app, input.id, input.baseRevision, deadline, input.opId);
      this.changed(input.app, revision);
      return { removed: true, revision };
    });
  }

  async restore(ownerId: string, input: { app: OfficeApp; id: string; baseRevision: number }, deadline = this.writeDeadline()): Promise<OfficeHomeItem> {
    return withinOfficeHomeDeadline(deadline, async () => {
      const record = await this.options.repository.restore(ownerId, input.app, input.id, input.baseRevision, deadline);
      this.changed(input.app, record.revision);
      return withState(record, "ok");
    });
  }

  async import(ownerId: string, input: { app: OfficeApp; entries: readonly { path: string; openedAt: string; source?: OfficeSource | undefined }[] }, deadline = this.writeDeadline()): Promise<{ imported: number }> {
    // Old slots may name files that are gone, so only the name is checked
    // here; `list` marks a gone file `missing`.
    const entries = input.entries.filter((entry) => resolveWithinHome(this.options.homePath, entry.path) !== null
      && !isLexicallyDeniedFileApiPath(this.options.homePath, entry.path));
    return withinOfficeHomeDeadline(deadline, async () => {
      const imported = await this.options.repository.import(ownerId, input.app, entries, deadline);
      if (imported > 0) this.changed(input.app, 1);
      return { imported };
    });
  }

  async thumbnail(path: string, deadline?: OfficeDeadline): Promise<{ thumbnail: OfficeThumbnail }> {
    if (!this.options.thumbnail) throw new OfficeHomeError("unavailable");
    return { thumbnail: await this.options.thumbnail(path, deadline) };
  }

  /**
   * The home itself must be reachable before any file under it is called
   * missing. A home that cannot be read is a misconfiguration or an outage:
   * `unavailable`, which the caller may retry.
   */
  private async requireHome(): Promise<void> {
    try {
      if ((await stat(this.options.homePath)).isDirectory()) return;
      console.warn("[office-home] home unavailable", "ENOTDIR");
    } catch (error: unknown) {
      console.warn("[office-home] home unavailable", errnoCode(error) ?? (error instanceof Error ? error.name : "UnknownError"));
    }
    throw new OfficeHomeError("unavailable");
  }

  /**
   * Whether one file of the home is there. `missing` is a confirmed absence;
   * `forbidden` a path the app file rules refuse (a link, a protected path);
   * `unknown` a check the disk could not answer. Anything that is not a file
   * system answer is a bug and propagates.
   */
  private async fileState(path: string): Promise<{ state: OfficeFileState; reason?: string }> {
    try {
      await resolveExistingAppFilePath(this.options.homePath, path);
      return { state: "ok" };
    } catch (error: unknown) {
      if (error instanceof AppFileError) {
        if (error.code === "not_found") return { state: "missing" };
        if (error.code === "forbidden") return { state: "forbidden" };
        return { state: "unknown", reason: error.code };
      }
      const errno = errnoCode(error);
      if (errno === undefined) throw error;
      return { state: "unknown", reason: errno };
    }
  }

  private changed(app: OfficeApp, revision: number): void {
    if (!this.options.publish) return;
    try { this.options.publish({ type: "office.home.changed", app, revision, at: this.clock().toISOString() }); }
    catch (error: unknown) {
      console.warn("[office-home] change listener failed", error instanceof Error ? error.name : "UnknownError");
    }
  }
}

function withState(record: OfficeHomeRecord, state: "ok" | "missing"): OfficeHomeItem {
  // Revision counts and the track-changes chip come from the engine with the thumbnails (plan layer O2).
  return { ...record, revisionCount: null, trackChanges: null, state };
}
