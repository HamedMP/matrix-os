import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open as openFile, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  STORE_ARTIFACT_JSON_MAX_BYTES, STORE_ARTIFACT_MAX_BYTES,
  STORE_SCRUB_CHUNK_BYTES, STORE_FINDING_KINDS,
  StoreError,
  STORE_BINARY_UNCHECKED_RULE,
  analyzeAppCapabilities,
  binaryUncheckedHit,
  isCredentialFilePath,
  scanDeterministicSecrets,
  type StoreDraftPatch,
  type StoreFindingKind,
  type StorePublishDraft,
  type StoreScanHit,
  type StoreScrubStatus,
  type StoreSubmission,
} from "@matrix-os/contracts/store";
import { makeCleanCopy, type CleanFile } from "./clean-copy.js";
import { rewriteRemovedFindings } from "./rewrite.js";
import { listPublishableApps } from "./publishable-apps.js";
import { applyFileHashes, applyScan, decide, emptyScrubState, leaveOut, markSeen, ScrubDecisionError, submitGuard, type ScrubState } from "./publish-state.js";

export const MAX_OPEN_DRAFTS = 3;
const MAX_SUBMITTED_DRAFTS = 10;
// All resident drafts, the shared slots lock, and the receipt being committed before pruning.
const MAX_DRAFT_LOCK_KEYS = MAX_OPEN_DRAFTS + MAX_SUBMITTED_DRAFTS + 2;
const MAX_DRAFT_WAITERS = 8;
const DRAFT_SLOTS_LOCK = "__draft_slots__";
const DRAFT_ID = /^[0-9a-f-]{36}$/;
const CLEAN_GENERATION = /^clean\.[0-9a-f-]{36}$/;
const DRAFT_TEMP = /^draft\.json\.[0-9a-f-]{36}\.tmp$/;

interface StoredDraft {
  id: string; appSlug: string; revision: number; step: StorePublishDraft["step"];
  listing: StorePublishDraft["listing"]; analysis: StorePublishDraft["analysis"];
  scrub: StoreScrubStatus; state: ScrubState; files: CleanFile[];
  cleanGeneration?: string;
  visibility: StorePublishDraft["visibility"]; autoUpdate: boolean; updatedAt: string; tables: number;
  submission?: StorePublishDraft["submission"];
  /**
   * The id of the last submit attempt, kept until the platform's answer is saved. A retry after a
   * lost reply reuses it, so the platform returns the version it already accepted.
   */
  pendingRequestId?: string;
}

function idleScrub(filesTotal: number): StoreScrubStatus {
  const pending = { status: "pending" as const };
  return { status: "idle", filesTotal, filesChecked: 0, chunk: 0, chunks: 0, currentDir: null, ai: "unavailable",
    rows: { clean_copy: { status: "done", found: filesTotal }, personal: pending, secret: pending, sample: pending, private_file: pending, credential: pending } };
}

/**
 * Publish drafts (S-B1..S-B3), durable as `data/store-staging/<id>/draft.json` (atomic tmp+rename)
 * next to the draft's clean copy. Every patch is revision-checked; one scrub runs at a time and
 * resumes per file after a restart (a file's scan is committed with the draft).
 */
const MAX_VISIBLE_FINDINGS = 1000;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * A file with nothing to remove is sent byte for byte. A file that needs a rewrite must be valid
 * UTF-8 (the scanner and rewriter work on UTF-8 text); anything else blocks the submit instead of
 * changing unrelated bytes.
 */
function rewriteBytes(path: string, bytes: Buffer, removed: ReadonlySet<string>, starts: Readonly<Record<string, number>> | null): Buffer {
  let text: string;
  try { text = UTF8.decode(bytes); }
  catch (error) { throw new StoreError("conflict", error); }
  return Buffer.from(rewriteRemovedFindings(path, text, removed, starts).text);
}

/** Platform answers that prove a submission was not accepted. */
const DEFINITE_REJECTIONS: ReadonlySet<string> = new Set(["conflict", "forbidden", "invalid_request", "not_found", "too_large", "busy"]);
/**
 * A refusal the platform gives before it reads the submission (publishing is paused for this
 * owner). It proves that this attempt was not accepted, and nothing about an earlier attempt with
 * the same request ID whose reply was lost.
 */
const REFUSED_UNREAD: ReadonlySet<string> = new Set(["paused"]);

export function shownFindings<T extends { kind: StoreFindingKind; state: string; file: string }>(
  findings: readonly T[], excluded: readonly string[], seenGroups: readonly StoreFindingKind[] = [],
): T[] {
  if (findings.length <= MAX_VISIBLE_FINDINGS) return [...findings];
  const left = new Set(excluded);
  const included = findings.filter(f => !left.has(f.file));
  const pending = (f: T) => f.state === "unseen" || f.state === "blocked";
  const open = included.filter(pending);
  const decided = included.filter(f => !pending(f));
  const visible = new Set<T>();
  // A group needs a visible row for Mark reviewed even after its last decision.
  for (const kind of STORE_FINDING_KINDS) {
    if (seenGroups.includes(kind)) continue;
    const representative = open.find(f => f.kind === kind) ?? decided.find(f => f.kind === kind);
    if (representative) visible.add(representative);
  }
  const openFiles = new Set([...visible].filter(pending).map(f => f.file));
  for (const finding of open) {
    if (visible.size === MAX_VISIBLE_FINDINGS) break;
    if (openFiles.has(finding.file)) continue;
    visible.add(finding);
    openFiles.add(finding.file);
  }
  for (const candidates of [open, decided]) {
    for (const finding of candidates) {
      if (visible.size === MAX_VISIBLE_FINDINGS) return [...visible];
      visible.add(finding);
    }
  }
  return [...visible];
}

export function createStoreDrafts(options: { homePath: string; now?: () => number }) {
  const now = options.now ?? Date.now;
  const root = join(options.homePath, "data/store-staging/drafts");
  const cache = new Map<string, StoredDraft>();
  const locks = new Map<string, { tail: Promise<void>; pending: number }>();
  // Only resident drafts can submit, and each reservation is released when its attempt settles.
  const submitting = new Set<string>();
  let activeScrub: string | null = null;
  let closed = false;
  let loading: Promise<void> | null = null;

  function cleanName(draft: StoredDraft): string {
    if (draft.cleanGeneration === undefined) return "clean";
    if (!CLEAN_GENERATION.test(draft.cleanGeneration)) throw new StoreError("conflict");
    return draft.cleanGeneration;
  }

  function cleanDir(draft: StoredDraft): string {
    return join(root, draft.id, cleanName(draft));
  }

  async function sweepDraftFiles(dir: string, keep: string): Promise<void> {
    for (const name of await readdir(dir)) {
      if (name === keep) continue;
      if (!DRAFT_TEMP.test(name) && !CLEAN_GENERATION.test(name) && name !== "clean" && name !== "clean.next" && name !== "clean.old") continue;
      const path = join(dir, name);
      if (!(await lstat(path)).isSymbolicLink()) await rm(path, { force: true, recursive: true });
    }
  }

  async function removeCopy(path: string): Promise<void> {
    try { await rm(path, { recursive: true, force: true }); }
    catch (error) {
      // The next load or rebuild retries cleanup using the committed generation pointer.
      console.warn("[store] clean copy cleanup failed", error instanceof Error ? error.name : "UnknownError");
    }
  }

  function expiredReceipts(): string[] {
    return [...cache]
      .flatMap(([id, draft]) => draft.submission ? [{ id, submittedAt: draft.submission.submittedAt }] : [])
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
      .slice(MAX_SUBMITTED_DRAFTS)
      .map(receipt => receipt.id);
  }

  async function pruneReceipt(id: string): Promise<void> {
    if (!cache.get(id)?.submission) return;
    const dir = join(root, id);
    try { await rm(join(dir, "draft.json"), { force: true }); }
    catch (error) {
      console.warn("[store] receipt pruning failed", error instanceof Error ? error.name : "UnknownError");
      return;
    }
    cache.delete(id);
    await removeCopy(dir);
  }

  function requireOpenSlot(): void {
    const open = [...cache.values()].filter(draft => !draft.submission).length;
    if (open >= MAX_OPEN_DRAFTS) throw new StoreError("busy");
  }

  async function persist(draft: StoredDraft): Promise<void> {
    const dir = join(root, draft.id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `draft.json.${randomUUID()}.tmp`);
    let renamed = false;
    try {
      await writeFile(tmp, JSON.stringify(draft), { mode: 0o600, flag: "wx" });
      await rename(tmp, join(dir, "draft.json"));
      renamed = true;
    } finally {
      if (!renamed) await rm(tmp, { force: true });
    }
    cache.set(draft.id, draft);
  }

  /** One shared load; a failed load is retried by the next caller instead of hiding drafts. */
  function loadAll(): Promise<void> {
    loading ??= (async () => {
      let entries: string[] = [];
      try { entries = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      for (const id of entries.filter(i => DRAFT_ID.test(i)).slice(0, 50)) {
        const dir = join(root, id);
        let draft: StoredDraft;
        try {
          draft = JSON.parse(await readFile(join(dir, "draft.json"), "utf8")) as StoredDraft;
        } catch (error) {
          // A folder without a readable draft is a creation that failed part way: remove it.
          if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR" || error instanceof SyntaxError) { await rm(dir, { recursive: true, force: true }); continue; }
          throw error;
        }
        const keep = cleanName(draft);
        if (keep === "clean") {
          // A legacy backup, if present, predates any metadata save for the replacement.
          const names = await readdir(dir, { withFileTypes: true });
          if (names.some(entry => entry.name === "clean.old" && entry.isDirectory())) {
            if (names.some(entry => entry.name === "clean" && entry.isDirectory())) await rm(join(dir, "clean"), { recursive: true, force: true });
            await rename(join(dir, "clean.old"), join(dir, "clean"));
          }
        }
        await sweepDraftFiles(dir, keep);
        // A scrub or upload that was running when the gateway stopped resumes or can be retried.
        if (draft.scrub.status === "running") draft.scrub = { ...draft.scrub, status: "paused" };
        delete (draft as StoredDraft & { submitting?: boolean }).submitting;
        cache.set(id, draft);
      }
      for (const id of expiredReceipts()) await pruneReceipt(id);
    })().catch((error: unknown) => { loading = null; throw error; });
    return loading;
  }

  function assertIdle(draft: StoredDraft): void {
    if (submitting.has(draft.id)) throw new StoreError("busy");
  }

  /**
   * Changes wait while a submit attempt is unconfirmed (its reply was lost): the retry must send
   * exactly what the platform may already have accepted. Submit (the retry) and discard stay open.
   */
  function assertEditable(draft: StoredDraft): void {
    assertIdle(draft);
    if (draft.pendingRequestId) throw new StoreError("busy");
    if (draft.submission) throw new StoreError("conflict");
  }

  async function rebuild(draft: StoredDraft, step: "privacy" | "details"): Promise<StorePublishDraft> {
    const dir = join(root, draft.id);
    await sweepDraftFiles(dir, cleanName(draft));
    const cleanGeneration = `clean.${randomUUID()}`;
    const target = join(dir, cleanGeneration);
    let next: StoredDraft;
    try {
      const files = await makeCleanCopy(join(options.homePath, "apps", draft.appSlug), target);
      const state = applyFileHashes(draft.state, Object.fromEntries(files.map(f => [f.path, f.sha256])));
      const scrub = idleScrub(files.length);
      if (step === "details") scrub.filesChecked = files.filter(f => state.files[f.path]?.scannedSha === f.sha256).length;
      next = await withIncludedIntegrations({
        ...draft, cleanGeneration, files, state, scrub, step,
        revision: draft.revision + 1, updatedAt: new Date(now()).toISOString(),
        ...(step === "details" ? { submission: null } : {}),
      });
      // Only a committed pointer makes the replacement visible to readers.
      await persist(next);
    } catch (error) {
      await removeCopy(target);
      throw error;
    }
    await removeCopy(cleanDir(draft));
    return view(next);
  }

  /** Reads the clean copy's text files and finds the integrations the code calls. */
  async function analyze(dir: string, files: readonly CleanFile[], excluded: readonly string[] = []): Promise<ReturnType<typeof analyzeAppCapabilities>> {
    // Every text file the platform will check, up to the upload's own size cap (a larger app cannot
    // be submitted anyway), so no integration call goes undeclared.
    const texts: { path: string; text: string }[] = [];
    let total = 0;
    const leftOut = new Set(excluded);
    for (const file of files) {
      if (!file.text || leftOut.has(file.path)) continue;
      total += file.bytes;
      if (total > STORE_ARTIFACT_MAX_BYTES) break;
      texts.push({ path: file.path, text: (await readFile(join(dir, file.path))).toString("utf8") });
    }
    return analyzeAppCapabilities(texts);
  }

  /** Declare current capabilities and carry forward the owner's choices for surviving services. */
  function declaredIntegrations(
    analysis: ReturnType<typeof analyzeAppCapabilities>,
    previous: StoredDraft["listing"]["integrations"] = [],
  ): StoredDraft["listing"]["integrations"] {
    return analysis.integrations.slice(0, 8).map(({ service, actions }) => {
      const choice = previous.find(integration => integration.service === service);
      return { service, actions: actions.slice(0, 16), required: choice?.required ?? true, withoutIt: choice?.withoutIt ?? "" };
    });
  }

  function analysisSummary(analysis: ReturnType<typeof analyzeAppCapabilities>): StoredDraft["analysis"] {
    return { ok: analysis.ok, filesAnalyzed: analysis.filesAnalyzed, notes: analysis.notes.map(n => n.slice(0, 300)) };
  }

  async function withIncludedIntegrations(draft: StoredDraft): Promise<StoredDraft> {
    const analysis = await analyze(cleanDir(draft), draft.files, draft.state.excluded);
    return {
      ...draft, analysis: analysisSummary(analysis),
      listing: { ...draft.listing, integrations: declaredIntegrations(analysis, draft.listing.integrations) },
    };
  }

  async function withLock<T>(id: string, fn: () => Promise<T>, caller: "request" | "worker" = "request"): Promise<T> {
    if (id !== DRAFT_SLOTS_LOCK) {
      await loadAll();
      getLoadedDraft(id);
    }
    const existing = locks.get(id);
    if (!existing && locks.size >= MAX_DRAFT_LOCK_KEYS) throw new StoreError("busy");
    const lock = existing ?? { tail: Promise.resolve(), pending: 0 };
    // Scrub and submission completions can make progress even when requests fill the queue.
    const maxPending = 1 + MAX_DRAFT_WAITERS + (caller === "worker" ? MAX_OPEN_DRAFTS : 0);
    if (lock.pending >= maxPending) throw new StoreError("busy");
    lock.pending += 1;
    locks.set(id, lock);
    const run = lock.tail.then(fn).finally(() => {
      lock.pending -= 1;
      if (lock.pending === 0) locks.delete(id);
    });
    lock.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  function view(draft: StoredDraft): StorePublishDraft {
    return {
      id: draft.id, appSlug: draft.appSlug, revision: draft.revision, step: draft.step, listing: draft.listing, analysis: draft.analysis,
      scrub: draft.scrub, findings: shownFindings(draft.state.findings, draft.state.excluded, draft.state.seenGroups), findingsHidden: Math.max(0, draft.state.findings.filter(f => !draft.state.excluded.includes(f.file)).length - MAX_VISIBLE_FINDINGS), seenGroups: draft.state.seenGroups, excludedFiles: draft.state.excluded,
      visibility: draft.visibility, autoUpdate: draft.autoUpdate, submission: draft.submission ?? null, canSubmit: submitGuard(draft.state), updatedAt: draft.updatedAt,
    };
  }

  function getLoadedDraft(id: string): StoredDraft {
    if (!DRAFT_ID.test(id)) throw new StoreError("invalid_request");
    const draft = cache.get(id);
    if (!draft) throw new StoreError("not_found");
    return draft;
  }

  async function get(id: string): Promise<StoredDraft> {
    await loadAll();
    return getLoadedDraft(id);
  }

  async function readText(draft: StoredDraft, file: CleanFile): Promise<string> {
    const handle = await openFile(join(cleanDir(draft), file.path), "r");
    try {
      const bytes = await handle.readFile();
      if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) throw new StoreError("conflict");
      return bytes.toString("utf8");
    } finally { await handle.close(); }
  }

  function recountRows(draft: StoredDraft, tables: number): StoreScrubStatus["rows"] {
    const count = (kind: string) => draft.state.findings.filter(f => f.kind === kind).length;
    return {
      clean_copy: { status: "done", found: draft.files.length },
      personal: { status: "done", found: count("personal") },
      secret: { status: "done", found: count("secret") },
      // Owner rows are never copied: the app ships with empty tables.
      sample: tables > 0 ? { status: "done", found: 0 } : { status: "skipped", reason: "no_tables" },
      private_file: { status: "done", found: count("private_file") },
      credential: { status: "done", found: count("credential") },
    };
  }

  async function runScrub(id: string, tables: number): Promise<void> {
    try {
      let draft = await get(id);
      const pending = draft.files.filter(f => !draft.state.excluded.includes(f.path) && draft.state.files[f.path]?.scannedSha !== f.sha256);
      const chunks = pending.reduce((n, f) => n + (f.text ? Math.max(1, Math.ceil(f.bytes / STORE_SCRUB_CHUNK_BYTES)) : 1), 0);
      let chunk = 0;
      for (const file of pending) {
        if (closed) return;
        const hits: StoreScanHit[] = [];
        if (isCredentialFilePath(file.path)) hits.push({ kind: "credential", ruleId: "credential.file", line: 1, match: file.path, confidence: "high", after: "removed", why: "A saved integration sign-in file." });
        if (file.text) {
          // The whole file is scanned at once (files are capped at 5 MB), exactly as the rewriter scans
          // it at submit: a match that crosses a chunk edge is still found, and finding ids match.
          const text = await readText(draft, file);
          hits.push(...scanDeterministicSecrets(text));
          chunk += Math.max(1, Math.ceil(file.bytes / STORE_SCRUB_CHUNK_BYTES));
        } else {
          // Binary contents are not scanned, so the file is never a silent pass: the owner sees it
          // and keeps it knowingly or leaves it out (Remove cannot rewrite its bytes).
          hits.push(binaryUncheckedHit(file.path));
          chunk += 1;
        }
        await withLock(id, async () => {
          draft = await get(id);
          // The scanner stops at 500 hits, so 500 may mean more: the file is blocked (leave it out)
          // instead of hiding the rest.
          const bounded = hits.length < 500 ? hits : [...hits.slice(0, 499), { kind: "credential" as const, ruleId: "scrub.too-many-findings", line: 1, match: file.path, confidence: "high" as const, after: "removed", why: "Too many findings to review in this file. Leave it out or clean it up, then check again." }];
          const state = applyScan(draft.state, file.path, file.sha256, bounded);
          const dir = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ".";
          await persist({ ...draft, state, scrub: { ...draft.scrub, status: "running", filesChecked: draft.scrub.filesChecked + 1, chunk, chunks, currentDir: dir }, updatedAt: new Date(now()).toISOString() });
        }, "worker");
      }
      await withLock(id, async () => {
        draft = await get(id);
        await persist({ ...draft, revision: draft.revision + 1, step: "review", scrub: { ...draft.scrub, status: "done", currentDir: null, rows: recountRows(draft, tables) }, updatedAt: new Date(now()).toISOString() });
      }, "worker");
    } catch (error) {
      console.warn("[store] scrub failed", error instanceof Error ? error.name : "UnknownError");
      await withLock(id, async () => { const draft = await get(id); await persist({ ...draft, scrub: { ...draft.scrub, status: "failed" } }); }, "worker").catch((persistError: unknown) => console.warn("[store] scrub state not saved", persistError instanceof Error ? persistError.name : "UnknownError"));
    } finally {
      if (activeScrub === id) activeScrub = null;
    }
  }

  /**
   * S-B6, under the slots lock: turns a submitted draft into the open draft of the next version.
   * The listing details and decisions carry over; the app is re-copied and only changed or added
   * files lose their checks (R-PS-4). It takes an editing slot like any open draft.
   */
  function startNextVersion(id: string): Promise<StorePublishDraft> {
    return withLock(id, async () => {
      const draft = await get(id);
      if (!draft.submission) throw new StoreError("conflict");
      if (activeScrub === id) throw new StoreError("busy");
      assertIdle(draft);
      requireOpenSlot();
      return rebuild(draft, "details");
    });
  }

  /**
   * Under the slots lock. One draft per app: an app that has one gets it back. With `newVersion`,
   * a draft that was submitted is first made the next version's draft; one that is already open
   * (the next version was started before) is returned as it is, so asking twice starts one.
   */
  async function createDraft(appSlug: string, newVersion: boolean): Promise<StorePublishDraft> {
      const existing = [...cache.values()].find(d => d.appSlug === appSlug);
      if (existing) return newVersion && existing.submission ? startNextVersion(existing.id) : view(existing);
      requireOpenSlot();
      const app = (await listPublishableApps(options.homePath, new Map())).find(a => a.slug === appSlug);
      if (!app) throw new StoreError("not_found");
      if (app.blockedReason) throw new StoreError("incompatible");
      const id = randomUUID();
      const cleanGeneration = `clean.${randomUUID()}`;
      const target = join(root, id, cleanGeneration);
      let files: CleanFile[];
      let analysis: ReturnType<typeof analyzeAppCapabilities>;
      try {
        files = await makeCleanCopy(join(options.homePath, "apps", appSlug), target);
        analysis = await analyze(target, files);
      } catch (error) {
        // A failed creation leaves nothing behind (the load-time sweep covers a crash here).
        await rm(join(root, id), { recursive: true, force: true });
        throw error;
      }
      const draft: StoredDraft = {
        id, appSlug, revision: 1, step: "details",
        listing: { name: app.name.slice(0, 40), category: "work", tagline: `${app.name}, made with Matrix`.slice(0, 80), about: "", integrations: declaredIntegrations(analysis) },
        analysis: { ok: analysis.ok, filesAnalyzed: analysis.filesAnalyzed, notes: analysis.notes.map(n => n.slice(0, 300)) },
        scrub: idleScrub(files.length),
        state: applyFileHashes(emptyScrubState(), Object.fromEntries(files.map(f => [f.path, f.sha256]))),
        // Off: nothing delivers an update automatically yet (installers update by hand).
        files, cleanGeneration, visibility: "public", autoUpdate: false, updatedAt: new Date(now()).toISOString(), tables: app.tables,
      };
      try { await persist(draft); }
      catch (error) { await rm(join(root, id), { recursive: true, force: true }); throw error; }
      return view(draft);
  }

  return {
    async apps() {
      await loadAll();
      return listPublishableApps(options.homePath, new Map([...cache.values()].map(d => [d.appSlug, d.id])));
    },
    /**
     * The app's draft, created when it has none. `newVersion` (a listing's "New version", which
     * knows the app and not the draft) also starts the next version when that draft was submitted.
     */
    async create(appSlug: string, options: { newVersion?: boolean } = {}): Promise<StorePublishDraft> {
      await loadAll();
      return withLock(DRAFT_SLOTS_LOCK, () => createDraft(appSlug, options.newVersion === true));
    },
    async get(id: string): Promise<StorePublishDraft> { return view(await get(id)); },
    async patch(id: string, patch: StoreDraftPatch): Promise<StorePublishDraft> {
      return withLock(id, async () => {
        const draft = await get(id);
        assertEditable(draft);
        // Optimistic concurrency: the write names the revision it was based on.
        if (draft.revision !== patch.baseRevision) throw new StoreError("conflict");
        let next: StoredDraft = { ...draft, revision: draft.revision + 1, updatedAt: new Date(now()).toISOString() };
        try {
          switch (patch.type) {
            case "details": next = { ...next, listing: patch.listing, step: draft.step === "details" ? "integrations" : draft.step }; break;
            case "visibility": next = { ...next, visibility: patch.visibility, autoUpdate: patch.autoUpdate, step: "ready" }; break;
            case "decide": next = { ...next, state: decide(draft.state, patch.findingId, patch.decision) }; break;
            case "seen": next = { ...next, state: markSeen(draft.state, patch.group) }; break;
            case "leave_out": {
              if (!draft.files.some(f => f.path === patch.file)) throw new StoreError("not_found");
              next = await withIncludedIntegrations({ ...next, state: leaveOut(draft.state, patch.file) });
              break;
            }
            default: { const exhaustive: never = patch; throw new StoreError("invalid_request", exhaustive); }
          }
        } catch (error) {
          if (error instanceof ScrubDecisionError) throw new StoreError(error.reason === "blocked" ? "conflict" : "not_found");
          throw error;
        }
        await persist(next);
        return view(next);
      });
    },
    async startScrub(id: string): Promise<StorePublishDraft> {
      if (closed) throw new StoreError("busy");
      const draft = await get(id);
      if (activeScrub && activeScrub !== id) throw new StoreError("busy");
      if (activeScrub === id) return view(draft);
      activeScrub = id;
      let started: StoredDraft;
      try {
        started = await withLock(id, async () => {
          const current = await get(id);
          assertEditable(current);
          const next = { ...current, step: "privacy" as const, scrub: { ...current.scrub, status: "running" as const } };
          await persist(next);
          return next;
        });
      } catch (error) {
        // The reservation is released when the scrub cannot start, or every draft stays busy.
        if (activeScrub === id) activeScrub = null;
        throw error;
      }
      void runScrub(id, started.tables ?? 0);
      return view(started);
    },
    /** "Check again" after a fix: re-copies the app and invalidates every changed or added file. */
    async refresh(id: string): Promise<StorePublishDraft> {
      return withLock(id, async () => {
        const draft = await get(id);
        assertEditable(draft);
        if (activeScrub === id) throw new StoreError("busy");
        return rebuild(draft, "privacy");
      });
    },
    async discard(id: string): Promise<void> {
      await withLock(id, async () => {
        assertIdle(await get(id));
        if (activeScrub === id) throw new StoreError("busy");
        await rm(join(root, id), { recursive: true, force: true });
        cache.delete(id);
      });
    },
    /**
     * R-RV-1: re-checks the submit guard under the draft lock, then builds the artifact from the
     * clean copy minus left-out files. The network call happens outside the lock; the draft records
     * the platform's answer afterwards.
     */
    async submit(id: string, send: (submission: StoreSubmission) => Promise<{ listingId: string; versionId: string; version: string }>): Promise<StorePublishDraft> {
      // Whether this call created the draft's request ID (false: it retries an earlier attempt's).
      let firstAttempt = false;
      const prepared = await withLock(id, async () => {
        const current = await get(id);
        assertIdle(current);
        if (current.submission) throw new StoreError("conflict");
        if (activeScrub === id) throw new StoreError("busy");
        if (!submitGuard(current.state).ok) throw new StoreError("conflict");
        const excluded = new Set(current.state.excluded);
        // Repair declarations saved by older gateways on first submit. A pending
        // request has to use the exact listing it may already have published.
        const draft = !current.pendingRequestId && excluded.size > 0 ? await withIncludedIntegrations(current) : current;
        const findings = draft.state.findings.filter(f => !excluded.has(f.file));
        // Findings are bounded by the clean copy's file cap and the scanner's per-file cap.
        const removals = Map.groupBy(findings.filter(f => f.state === "removed"), f => f.file);
        const files: { path: string; base64: string }[] = [];
        let total = 0;
        for (const file of draft.files) {
          if (excluded.has(file.path)) continue;
          const bytes = await readFile(join(cleanDir(draft), file.path));
          // The bytes sent must be the bytes the scrub checked.
          const checked = draft.state.files[file.path];
          if (createHash("sha256").update(bytes).digest("hex") !== checked?.scannedSha) throw new StoreError("conflict");
          // Binary bytes leave the computer only on the owner's explicit Keep. This also holds a draft
          // back that was checked before binary files were reported (it has no such finding).
          if (!file.text && !draft.state.findings.some(f => f.file === file.path && f.ruleId === STORE_BINARY_UNCHECKED_RULE && f.state === "kept")) throw new StoreError("conflict");
          // R-SC-3: what the creator removed is rewritten out of the bytes that leave the computer.
          const selected = removals.get(file.path);
          if (selected && !file.text) throw new StoreError("conflict");
          const out = selected ? rewriteBytes(file.path, bytes, new Set(selected.map(f => f.id)), checked.findingStarts ?? null) : bytes;
          removals.delete(file.path);
          total += out.length;
          if (total > STORE_ARTIFACT_MAX_BYTES) throw new StoreError("too_large");
          files.push({ path: file.path, base64: out.toString("base64") });
        }
        if (removals.size) throw new StoreError("conflict");
        const artifact = Buffer.from(JSON.stringify({ format: "matrix-store-artifact/1", files }));
        if (artifact.length > STORE_ARTIFACT_JSON_MAX_BYTES) throw new StoreError("too_large");
        const submission: StoreSubmission = {
          appSlug: draft.appSlug,
          listing: { ...draft.listing, integrations: draft.listing.integrations.map(i => ({ ...i, name: i.service.split("_").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ").slice(0, 60) })) },
          visibility: draft.visibility, autoUpdate: draft.autoUpdate,
          scrubSummary: { removed: findings.filter(f => f.state === "removed").length, kept: findings.filter(f => f.state === "kept").length, filesChecked: Math.max(1, draft.scrub.filesChecked), findingHashes: findings.map(f => f.id).slice(0, 1000) },
          artifact: { sha256: createHash("sha256").update(artifact).digest("hex"), base64: artifact.toString("base64") },
          requestId: draft.pendingRequestId ?? randomUUID(),
        };
        // Persist the request ID before sending, then reserve the draft for this live attempt.
        firstAttempt = !draft.pendingRequestId;
        if (firstAttempt) await persist({ ...draft, pendingRequestId: submission.requestId });
        submitting.add(id);
        return submission;
      });
      try {
        let accepted: Awaited<ReturnType<typeof send>>;
        try { accepted = await send(prepared); }
        catch (error) {
          // A definite rejection allows edits again. An uncertain result (a timeout, a 5xx, a lost
          // reply) retains the same request ID. A refusal given before the submission was read
          // clears only an ID this attempt created: an earlier attempt's outcome is still unknown.
          const definite = error instanceof StoreError && (DEFINITE_REJECTIONS.has(error.code) || (firstAttempt && REFUSED_UNREAD.has(error.code)));
          if (definite) {
            await withLock(id, async () => {
              const draft = await get(id);
              await persist({ ...draft, pendingRequestId: undefined });
            }, "worker");
          }
          throw error;
        }
        return await withLock(DRAFT_SLOTS_LOCK, async () => {
          const receipt = await withLock(id, async () => {
            const draft = await get(id);
            const submittedAt = new Date(now()).toISOString();
            const next = { ...draft, pendingRequestId: undefined, revision: draft.revision + 1, step: "submitted" as const,
              submission: { listingId: accepted.listingId, versionId: accepted.versionId, version: accepted.version, submittedAt }, updatedAt: submittedAt };
            await persist(next);
            return view(next);
          }, "worker");
          for (const expired of expiredReceipts()) await withLock(expired, () => pruneReceipt(expired), "worker");
          return receipt;
        }, "worker");
      } finally {
        submitting.delete(id);
      }
    },
    /** S-B6: start the next version from a submitted draft, by draft id (the Submitted timeline). */
    async newVersion(id: string): Promise<StorePublishDraft> {
      await get(id);
      return withLock(DRAFT_SLOTS_LOCK, () => startNextVersion(id));
    },
    close(): void { closed = true; },
  };
}

export type StoreDrafts = ReturnType<typeof createStoreDrafts>;
