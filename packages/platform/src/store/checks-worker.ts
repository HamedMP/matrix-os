import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import {
  STORE_ARTIFACT_JSON_MAX_BYTES,
  STORE_REQUIRED_CHECK_IDS,
  StoreError,
  analyzeAppCapabilities,
  detectExternalResources,
  detectObfuscation,
  detectRemoteCode,
  isReservedStoreSlug,
  scanDeterministicSecrets,
  validateStoreArtifact,
  type StoreCheckId,
} from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';
import { sweepOrphanArtifacts, type StoreArtifactStore } from './artifact-store.js';
import type { StoreSigner } from './signing.js';
import { decodeArtifact, goLive } from './submissions.js';

export const CHECK_LEASE_MS = 2 * 60_000;
/** Every file that looks like text is checked, whatever its extension (.yaml, .pem, .env, ...). */
function looksLikeText(bytes: Buffer): boolean {
  return !bytes.subarray(0, 8192).includes(0);
}

type CheckRow = { checkId: StoreCheckId; status: 'passed' | 'failed' | 'skipped'; detail: string };
const NOT_REACHED = { status: 'skipped', detail: 'not_reached' } as const;

/** R-RV-1 automated checks over the stored artifact. Pure over the files; fetches nothing. */
export function runStoreChecks(files: { path: string; bytes: Buffer }[], declared: { id: string; actions: string[] }[], totalBytes: number): CheckRow[] {
  const texts = files.filter(f => looksLikeText(f.bytes)).map(f => ({ path: f.path, text: f.bytes.toString('utf8') }));
  const rows: CheckRow[] = [];
  // The computer's verifier runs the same validation (validateStoreArtifact), so a version that
  // passes here is one a computer installs. A check the validation did not reach is `skipped`
  // (never a pass); the version is rejected by the check that failed.
  const shape = validateStoreArtifact(files);
  const runtimeKnown = shape.ok || (shape.check === 'manifest' && (shape.detail === 'invalid_build' || shape.detail === 'missing_built_entry' || shape.detail === 'missing_index_html'));
  rows.push(shape.ok ? { checkId: 'manifest', status: 'passed', detail: 'has_entry' }
    : shape.check === 'manifest' ? { checkId: 'manifest', status: 'failed', detail: shape.detail } : { checkId: 'manifest', ...NOT_REACHED });
  rows.push(runtimeKnown ? { checkId: 'runtime', status: 'passed', detail: 'static_or_vite' }
    : !shape.ok && shape.check === 'runtime' ? { checkId: 'runtime', status: 'failed', detail: shape.detail } : { checkId: 'runtime', ...NOT_REACHED });
  // A secret the creator restored, or one the on-device check missed, fails here (R-RV-1).
  // Only text is rescanned. A binary file is not scanned here and this pass is no proof that it is
  // safe: it is in the artifact because its owner kept it knowingly in the on-device privacy check,
  // which reports every binary file (rule `binary.unchecked`) and refuses to upload one that was
  // not kept. The detail says how many files were left unscanned, so a pass is never read as more.
  const leaked = texts.some(t => scanDeterministicSecrets(t.text).some(h => (h.kind === 'secret' || h.kind === 'credential') && h.confidence === 'high'));
  const binaryFiles = files.length - texts.length;
  rows.push(leaked ? { checkId: 'secret_rescan', status: 'failed', detail: 'high_confidence_secret' }
    : { checkId: 'secret_rescan', status: 'passed', detail: binaryFiles > 0 ? `${texts.length}_text_files_${binaryFiles}_binary_not_scanned` : `${texts.length}_files` });
  const analysis = analyzeAppCapabilities(texts);
  const unused = new Set(declared.flatMap(d => d.actions.map(a => `${d.id}.${a}`)));
  let undeclared = false;
  for (const integration of analysis.integrations) {
    for (const action of integration.actions) {
      if (!unused.delete(`${integration.service}.${action}`)) undeclared = true;
    }
  }
  const capabilitiesProblem = !analysis.ok ? (analysis.filesAnalyzed === 0 ? 'nothing_analyzed' : 'too_many_actions')
    : undeclared ? 'undeclared_integration' : unused.size > 0 ? 'unused_declared_integration' : null;
  rows.push(capabilitiesProblem
    ? { checkId: 'capabilities', status: 'failed', detail: capabilitiesProblem }
    : { checkId: 'capabilities', status: 'passed', detail: 'declared_matches_code' });
  rows.push(texts.some(t => detectRemoteCode(t.text)) ? { checkId: 'remote_code', status: 'failed', detail: 'remote_code' } : { checkId: 'remote_code', status: 'passed', detail: 'none' });
  let obfuscation: string | null = null;
  for (const text of texts) {
    obfuscation = detectObfuscation(text);
    if (obfuscation) break;
  }
  rows.push(obfuscation ? { checkId: 'obfuscation', status: 'failed', detail: obfuscation } : { checkId: 'obfuscation', status: 'passed', detail: 'none' });
  rows.push(texts.some(detectExternalResources) ? { checkId: 'external_resources', status: 'failed', detail: 'external_resource' }
    : { checkId: 'external_resources', status: 'passed', detail: 'none' });
  rows.push(totalBytes > STORE_ARTIFACT_JSON_MAX_BYTES ? { checkId: 'size', status: 'failed', detail: 'too_large' }
    : !shape.ok && shape.check === 'size' ? { checkId: 'size', status: 'failed', detail: shape.detail } : { checkId: 'size', status: 'passed', detail: 'within_limit' });
  return rows;
}

async function checkStoredArtifact(artifacts: StoreArtifactStore, digest: string | null, capabilities: unknown): Promise<CheckRow[]> {
  let bytes: Uint8Array | null;
  try { bytes = digest ? await artifacts.get(digest) : null; }
  catch (error) {
    if (!(error instanceof StoreError) || error.code !== 'too_large') throw error;
    return [{ checkId: 'size', status: 'failed', detail: 'too_large' }];
  }
  if (!bytes) return [{ checkId: 'integrity', status: 'failed', detail: 'artifact_missing' }];
  if (createHash('sha256').update(bytes).digest('hex') !== digest) {
    return [{ checkId: 'integrity', status: 'failed', detail: 'sha_mismatch' }];
  }
  const integrity = { checkId: 'integrity', status: 'passed', detail: 'sha_matches' } as const;
  let artifact: ReturnType<typeof decodeArtifact>;
  try { artifact = decodeArtifact(bytes); }
  catch (error) {
    if (!(error instanceof StoreError)) throw error;
    if (error.code === 'too_large') return [integrity, { checkId: 'size', status: 'failed', detail: 'too_large' }];
    if (error.code === 'invalid_request') return [integrity, { checkId: 'manifest', status: 'failed', detail: 'invalid_artifact' }];
    throw error;
  }
  const files = artifact.files.map(f => ({ path: f.path, bytes: Buffer.from(f.base64, 'base64') }));
  const declared = (typeof capabilities === 'string' ? JSON.parse(capabilities) : capabilities) as { id: string; actions: string[] }[];
  return [integrity, ...runStoreChecks(files, declared, bytes.length)];
}

/**
 * One pass of the checks worker: claim a version in `checks` with FOR UPDATE SKIP LOCKED and a 2
 * minute lease, read its artifact (outside the transaction), then write every check row and the
 * transition in one transaction. Zero check rows never moves a version forward. Returns the
 * version it decided, or null when there was nothing to claim or its claim was superseded.
 */
export async function runChecksOnce(db: PlatformDB, artifacts: StoreArtifactStore, signer: StoreSigner | null, now: () => Date = () => new Date()): Promise<string | null> {
  const claimed = await db.transaction(async trx => {
    const row = await sql<{ id: string; artifact_sha256: string | null; capabilities: unknown; review_required: boolean; listing_id: string; revision: number }>`
      SELECT id, artifact_sha256, capabilities, review_required, listing_id, revision FROM store_listing_versions
      WHERE state = 'checks' AND (lease_until IS NULL OR lease_until < ${now().toISOString()})
      ORDER BY submitted_at LIMIT 1 FOR UPDATE SKIP LOCKED`.execute(trx.executor);
    const version = row.rows[0];
    if (!version) return null;
    // The claim token: every claim moves the revision, so a later claim (after this lease expired)
    // invalidates this one. The final write below names the revision this claim produced.
    const lease = await trx.executor.updateTable('store_listing_versions')
      .set({ lease_until: new Date(now().getTime() + CHECK_LEASE_MS).toISOString(), revision: sql`revision + 1` })
      .where('id', '=', version.id).returning('revision').executeTakeFirstOrThrow();
    return { ...version, revision: lease.revision };
  });
  if (!claimed) return null;
  const results = await checkStoredArtifact(artifacts, claimed.artifact_sha256, claimed.capabilities);
  // A name no computer installs (accepted before submission refused it) fails here, with a reason
  // the publisher sees, instead of going live and failing on every Get.
  const listing = await db.executor.selectFrom('store_listings').select(['slug', 'first_party']).where('id', '=', claimed.listing_id).executeTakeFirst();
  if (listing && !listing.first_party && isReservedStoreSlug(listing.slug)) {
    results.splice(0, results.length, ...results.filter(row => row.checkId !== 'manifest'), { checkId: 'manifest', status: 'failed', detail: 'reserved_slug' });
  }
  const rows = STORE_REQUIRED_CHECK_IDS.map(checkId => results.find(row => row.checkId === checkId) ?? { checkId, ...NOT_REACHED });
  const at = now().toISOString();
  return db.transaction(async trx => {
    // StorePublish.tla LiveOnlyAfterChecks: every check ran and passed; a skipped check never goes live.
    const passed = rows.every(r => r.status === 'passed');
    const next = !passed ? 'rejected' : claimed.review_required || !signer ? 'in_review' : 'live';
    if (passed && !signer) rows.push({ checkId: 'signer', status: 'skipped', detail: 'signer_unavailable' });
    // The fence comes first and takes the row lock: a worker whose claim was superseded (its lease
    // expired and another worker claimed, finished, or the version was withdrawn) matches no row
    // and writes nothing, neither check rows nor state.
    const moved = await trx.executor.updateTable('store_listing_versions')
      .set({ state: next, lease_until: null, revision: sql`revision + 1`, ...(next === 'in_review' ? {} : { decided_at: at }) })
      .where('id', '=', claimed.id).where('state', '=', 'checks').where('revision', '=', claimed.revision)
      .returning('id').executeTakeFirst();
    if (!moved) return null;
    for (const row of rows) {
      await trx.executor.insertInto('store_checks').values({ version_id: claimed.id, check_id: row.checkId, status: row.status, detail_code: row.detail, ran_at: at })
        .onConflict(oc => oc.columns(['version_id', 'check_id']).doUpdateSet({ status: row.status, detail_code: row.detail, ran_at: at })).execute();
    }
    // A removed listing is never revived: its version is withdrawn instead of going live.
    if (next === 'live' && !await goLive(trx, claimed.listing_id, claimed.id, at)) {
      await trx.executor.updateTable('store_listing_versions').set({ state: 'withdrawn' }).where('id', '=', claimed.id).execute();
    }
    return claimed.id;
  });
}

export const ORPHAN_SWEEP_INTERVAL_MS = 60 * 60_000;
/** While a sweep still has pages of the store to read, the next page is read a minute later. */
const ORPHAN_SWEEP_NEXT_PAGE_MS = 60_000;

/**
 * Runs every 15 s until stopped; stop() waits for the pass in flight, and a crash is reclaimed by
 * the lease. `enabled` is the Store rollout switch: while it is closed the worker idles. The same
 * loop runs the orphan artifact sweep (one bounded page, hourly), so stop() waits for it too.
 */
export function createStoreChecksWorker(options: { db: PlatformDB; artifacts: StoreArtifactStore; signer: StoreSigner | null; intervalMs?: number; sweepEveryMs?: number; enabled?: () => Promise<boolean>; now?: () => number }) {
  const clock = options.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let inFlight: Promise<unknown> = Promise.resolve();
  let nextSweepAt = 0;
  let sweepCursor: string | null = null;
  const sweep = async (): Promise<void> => {
    if (stopped || clock() < nextSweepAt) return;
    nextSweepAt = clock() + (options.sweepEveryMs ?? ORPHAN_SWEEP_INTERVAL_MS);
    try {
      const swept = await sweepOrphanArtifacts(options.db, options.artifacts, { now: clock, cursor: sweepCursor });
      sweepCursor = swept.nextCursor;
      if (sweepCursor) nextSweepAt = Math.min(nextSweepAt, clock() + ORPHAN_SWEEP_NEXT_PAGE_MS);
      if (swept.deleted > 0) console.log(`[store] removed ${swept.deleted} unreferenced artifact(s)`);
    } catch (error) {
      sweepCursor = null;
      console.warn('[store] orphan artifact sweep failed', error instanceof Error ? error.name : 'UnknownError');
    }
  };
  const tick = () => {
    if (stopped) return;
    inFlight = (options.enabled ? options.enabled() : Promise.resolve(true))
      .then(async open => { if (!open) return; await runChecksOnce(options.db, options.artifacts, options.signer); await sweep(); })
      .catch((error: unknown) => console.warn('[store] checks pass failed', error instanceof Error ? error.name : 'UnknownError'))
      .finally(() => { if (!stopped) timer = setTimeout(tick, options.intervalMs ?? 15_000); });
  };
  timer = setTimeout(tick, options.intervalMs ?? 15_000);
  return {
    async stop() { stopped = true; if (timer) clearTimeout(timer); await inFlight; },
  };
}
