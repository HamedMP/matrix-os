import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createImportStaging, ImportStagingError, MAX_ACTIVE_IMPORT_JOBS } from '../../../packages/gateway/src/imports/staging.js';
import { createStagingSweeper, STAGING_TTL_MS } from '../../../packages/gateway/src/imports/staging-sweeper.js';

const PART = 16;
const plenty = async () => 10 * 1024 ** 4;

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof ImportStagingError) return error.code;
    throw error;
  }
  return 'no error';
}

/** Spec 2793 D2 / R-IMP-3: export uploads are staged on the computer's own disk, resumable, and cleaned up. */
describe('import staging', () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'import-staging-')); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  const staging = (freeBytes = plenty) => createImportStaging({ homePath: home, partBytes: PART, freeBytes });
  const part = (text: string) => Readable.from([Buffer.from(text)]);

  it('stages parts under MATRIX_HOME/.cache/imports and assembles the archive', async () => {
    const store = staging();
    const job = await store.begin({ sizeBytes: 40 });
    expect(job).toMatchObject({ partCount: 3, received: [] });
    await store.putPart(job.jobId, 2, part('c'.repeat(8)));
    await store.putPart(job.jobId, 0, part('a'.repeat(16)));
    await store.putPart(job.jobId, 1, part('b'.repeat(16)));
    const path = await store.assemble(job.jobId);
    expect(path).toBe(join(home, '.cache', 'imports', job.jobId, 'export.zip'));
    expect(await readFile(path, 'utf8')).toBe(`${'a'.repeat(16)}${'b'.repeat(16)}${'c'.repeat(8)}`);
    expect((await readdir(join(home, '.cache', 'imports', job.jobId))).sort()).toEqual(['export.zip', 'meta.json']);
  });

  it('resumes after a gateway restart with only the missing parts', async () => {
    const job = await staging().begin({ sizeBytes: 32 });
    await staging().putPart(job.jobId, 0, part('a'.repeat(16)));
    // A new instance (restarted gateway) reads what was received from disk.
    expect((await staging().status(job.jobId)).received).toEqual([0]);
  });

  it('refuses a begin without room for the upload and its assembled copy', async () => {
    expect(await codeOf(staging(async () => 100).begin({ sizeBytes: 40 }))).toBe('import_disk_full');
    expect(await codeOf(staging().begin({ sizeBytes: 3 * 1024 ** 3 }))).toBe('import_too_large');
  });

  it('never lets the job id steer the staging path', async () => {
    const store = staging();
    for (const jobId of ['../../etc', 'a'.repeat(32) + '/..', 'A'.repeat(32), '']) {
      expect(await codeOf(store.status(jobId))).toBe('not_found');
      expect(await codeOf(store.putPart(jobId, 0, part('x')))).toBe('not_found');
    }
  });

  it('refuses a part larger or smaller than expected and an index out of range, keeping no partial file', async () => {
    const store = staging();
    const job = await store.begin({ sizeBytes: 32 });
    expect(await codeOf(store.putPart(job.jobId, 0, part('a'.repeat(17))))).toBe('invalid_request');
    expect(await codeOf(store.putPart(job.jobId, 0, part('a'.repeat(15))))).toBe('invalid_request');
    expect(await codeOf(store.putPart(job.jobId, 2, part('a'.repeat(16))))).toBe('invalid_request');
    expect((await readdir(join(home, '.cache', 'imports', job.jobId)))).toEqual(['meta.json']);
  });

  it('caps active jobs and removes a cancelled job', async () => {
    const store = staging();
    const jobs = [];
    for (let index = 0; index < MAX_ACTIVE_IMPORT_JOBS; index += 1) jobs.push(await store.begin({ sizeBytes: 16 }));
    expect(await codeOf(store.begin({ sizeBytes: 16 }))).toBe('busy');
    await store.cancel(jobs[0]!.jobId);
    expect(await codeOf(store.status(jobs[0]!.jobId))).toBe('not_found');
    await store.begin({ sizeBytes: 16 });
  });
});

describe('import staging sweeper', () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'import-sweep-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('deletes jobs older than 24 h, keeps fresh ones, and never follows or removes a symlink', async () => {
    const old = 'a'.repeat(32);
    const fresh = 'b'.repeat(32);
    const outside = await mkdtemp(join(tmpdir(), 'import-outside-'));
    await writeFile(join(outside, 'keep.txt'), 'keep');
    for (const name of [old, fresh]) await mkdir(join(root, name));
    const link = 'c'.repeat(32);
    await symlink(outside, join(root, link));
    const now = Date.now();
    const past = new Date(now - STAGING_TTL_MS - 60_000);
    await utimes(join(root, old), past, past);
    const sweeper = createStagingSweeper({ root, now: () => now, log: () => {} });
    expect(await sweeper.sweep()).toBe(1);
    expect((await readdir(root)).sort()).toEqual([fresh, link]);
    expect((await lstat(join(root, link))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
    await rm(outside, { recursive: true, force: true });
  });

  it('stops sweeping after stop()', async () => {
    const old = 'd'.repeat(32);
    await mkdir(join(root, old));
    const past = new Date(Date.now() - STAGING_TTL_MS - 60_000);
    await utimes(join(root, old), past, past);
    const sweeper = createStagingSweeper({ root, log: () => {} });
    sweeper.stop();
    sweeper.start();
    expect(await sweeper.sweep()).toBe(0);
    expect(await readdir(root)).toEqual([old]);
  });
});
