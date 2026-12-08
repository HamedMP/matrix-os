/**
 * Export uploads staged on the owner's own disk (spec 2793 D2, R-IMP-3): parts
 * of at most 8 MiB land under `$MATRIX_HOME/.cache/imports/<jobId>/`, never in
 * Matrix's object store. A job survives a gateway restart: what was received
 * is read back from disk, so the client resumes with the missing parts. Job
 * ids are generated here and validated on every call, so a request can never
 * steer the staging path.
 */
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CHATGPT_EXPORT_LIMITS } from '@matrix-os/contracts/growth';

export const IMPORT_PART_BYTES = 8 * 1024 * 1024;
export const MAX_ACTIVE_IMPORT_JOBS = 4;
/** Room kept free beyond the upload itself (the assembled file needs the same again). */
const DISK_MARGIN_BYTES = 512 * 1024 * 1024;
const JOB_ID = /^[a-f0-9]{32}$/;

export type StagingErrorCode = 'import_too_large' | 'import_disk_full' | 'import_invalid_archive' | 'not_found' | 'busy' | 'invalid_request';

export class ImportStagingError extends Error {
  constructor(readonly code: StagingErrorCode) {
    super(code);
    this.name = 'ImportStagingError';
  }
}

export interface StagedJob {
  jobId: string;
  sizeBytes: number;
  partBytes: number;
  partCount: number;
  received: number[];
  assembled: boolean;
  createdAt: string;
  /** Which export the job holds (older jobs without one are ChatGPT exports). */
  kind: StagedExportKind;
}

export type StagedExportKind = 'chatgpt_export' | 'claude_export' | 'gemini_takeout';
const STAGED_KINDS: ReadonlySet<string> = new Set(['chatgpt_export', 'claude_export', 'gemini_takeout']);

interface JobMeta { sizeBytes: number; createdAt: string; kind?: StagedExportKind }

export interface ImportStaging {
  root: string;
  begin(input: { sizeBytes: number; kind?: StagedExportKind }): Promise<StagedJob>;
  putPart(jobId: string, index: number, body: ReadableStream<Uint8Array> | Readable): Promise<StagedJob>;
  status(jobId: string): Promise<StagedJob>;
  /** Joins the parts into one archive file and returns its path. */
  assemble(jobId: string): Promise<string>;
  archivePath(jobId: string): Promise<string>;
  cancel(jobId: string): Promise<void>;
}

export interface ImportStagingOptions {
  homePath: string;
  now?: () => Date;
  /** Tests inject free space; production asks the filesystem. */
  freeBytes?: (path: string) => Promise<number>;
  partBytes?: number;
}

async function filesystemFreeBytes(path: string): Promise<number> {
  const stats = await statfs(path);
  return Number(stats.bavail) * Number(stats.bsize);
}

export function createImportStaging(options: ImportStagingOptions): ImportStaging {
  const root = resolve(options.homePath, '.cache', 'imports');
  const now = options.now ?? (() => new Date());
  const freeBytes = options.freeBytes ?? filesystemFreeBytes;
  const partBytes = options.partBytes ?? IMPORT_PART_BYTES;

  function jobDir(jobId: string): string {
    if (!JOB_ID.test(jobId)) throw new ImportStagingError('not_found');
    return join(root, jobId);
  }

  async function readMeta(jobId: string): Promise<JobMeta> {
    let text: string;
    try {
      text = await readFile(join(jobDir(jobId), 'meta.json'), 'utf8');
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ImportStagingError('not_found');
      throw error;
    }
    const meta = JSON.parse(text) as JobMeta;
    if (!Number.isSafeInteger(meta.sizeBytes) || meta.sizeBytes <= 0) throw new ImportStagingError('not_found');
    return meta;
  }

  async function describe(jobId: string): Promise<StagedJob> {
    const meta = await readMeta(jobId);
    const names = await readdir(jobDir(jobId));
    const received = names.map((name) => /^part-(\d{1,5})$/.exec(name)?.[1]).filter((value): value is string => value !== undefined)
      .map(Number).sort((a, b) => a - b);
    return {
      jobId, sizeBytes: meta.sizeBytes, partBytes, partCount: Math.ceil(meta.sizeBytes / partBytes), received,
      assembled: names.includes('export.zip'), createdAt: meta.createdAt,
      kind: meta.kind && STAGED_KINDS.has(meta.kind) ? meta.kind : 'chatgpt_export',
    };
  }

  async function activeJobs(): Promise<number> {
    try {
      return (await readdir(root)).filter((name) => JOB_ID.test(name)).length;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
  }

  return {
    root,
    async begin({ sizeBytes, kind = 'chatgpt_export' }) {
      if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) throw new ImportStagingError('invalid_request');
      if (sizeBytes > CHATGPT_EXPORT_LIMITS.maxArchiveBytes) throw new ImportStagingError('import_too_large');
      await mkdir(root, { recursive: true, mode: 0o700 });
      if (await activeJobs() >= MAX_ACTIVE_IMPORT_JOBS) throw new ImportStagingError('busy');
      // Parts plus the assembled archive, plus a margin.
      if (await freeBytes(root) < sizeBytes * 2 + DISK_MARGIN_BYTES) throw new ImportStagingError('import_disk_full');
      const jobId = randomBytes(16).toString('hex');
      await mkdir(jobDir(jobId), { mode: 0o700 });
      const meta: JobMeta = { sizeBytes, createdAt: now().toISOString(), kind };
      await writeFile(join(jobDir(jobId), 'meta.json'), JSON.stringify(meta), { flag: 'wx', mode: 0o600 });
      return describe(jobId);
    },

    async putPart(jobId, index, body) {
      const job = await describe(jobId);
      if (job.assembled) throw new ImportStagingError('invalid_request');
      if (!Number.isInteger(index) || index < 0 || index >= job.partCount) throw new ImportStagingError('invalid_request');
      const expected = index === job.partCount - 1 ? job.sizeBytes - index * partBytes : partBytes;
      const dir = jobDir(jobId);
      const temporary = join(dir, `part-${index}.${randomBytes(4).toString('hex')}.tmp`);
      let written = 0;
      const source = body instanceof Readable ? body : Readable.fromWeb(body as import('node:stream/web').ReadableStream<Uint8Array>);
      try {
        await pipeline(source, async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            written += chunk.length;
            if (written > expected) throw new ImportStagingError('invalid_request');
            yield chunk;
          }
        }, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
        if (written !== expected) throw new ImportStagingError('invalid_request');
        // A resent part replaces the earlier copy atomically.
        await rename(temporary, join(dir, `part-${index}`));
      } catch (error: unknown) {
        await rm(temporary, { force: true });
        throw error;
      }
      return describe(jobId);
    },

    status: describe,

    async assemble(jobId) {
      const job = await describe(jobId);
      const dir = jobDir(jobId);
      const target = join(dir, 'export.zip');
      if (job.assembled) return target;
      if (job.received.length !== job.partCount) throw new ImportStagingError('invalid_request');
      const temporary = join(dir, 'export.zip.tmp');
      await pipeline(async function* () {
        for (let index = 0; index < job.partCount; index += 1) {
          for await (const chunk of createReadStream(join(dir, `part-${index}`))) yield chunk as Buffer;
        }
      }, createWriteStream(temporary, { flags: 'w', mode: 0o600 }));
      if ((await stat(temporary)).size !== job.sizeBytes) {
        await rm(temporary, { force: true });
        throw new ImportStagingError('import_invalid_archive');
      }
      await rename(temporary, target);
      for (let index = 0; index < job.partCount; index += 1) await rm(join(dir, `part-${index}`), { force: true });
      return target;
    },

    async archivePath(jobId) {
      const job = await describe(jobId);
      if (!job.assembled) throw new ImportStagingError('not_found');
      return join(jobDir(jobId), 'export.zip');
    },

    async cancel(jobId) {
      await readMeta(jobId);
      await rm(jobDir(jobId), { recursive: true, force: true });
    },
  };
}
