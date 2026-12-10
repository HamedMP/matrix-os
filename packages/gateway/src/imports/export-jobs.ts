/**
 * Runs a staged ChatGPT export into private imported Chats (spec 2793 D2).
 * Progress is written next to the staged archive, so a gateway restart
 * resumes the job; already published conversations come back as
 * deduplicated. The staging directory is removed when the job ends, and a
 * small capped in-memory summary answers status afterwards.
 */
import { readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ChatGptExportError } from '@matrix-os/contracts/growth';
import type { LocalChatImportPublisher } from '../chat/local-import/publication.js';
import { readChatExport } from './chatgpt-export-reader.js';
import { chatgptSourceUuid, projectChatGptConversation, type ExportHarness } from './chatgpt-projection.js';
import { ImportStagingError, type ImportStaging, type StagedExportKind, type StagedJob } from './staging.js';

/** The Chat harness each export kind publishes as (import provenance and the Chat's source label). */
const EXPORT_HARNESS: Record<StagedExportKind, ExportHarness> = { chatgpt_export: 'chatgpt', claude_export: 'claude_ai', gemini_takeout: 'gemini' };

export type ExportJobState = 'uploading' | 'importing' | 'done' | 'failed' | 'cancelled';

export interface ExportJobProgress {
  state: ExportJobState;
  imported: number;
  deduplicated: number;
  failed: number;
  errorCode?: 'import_too_large' | 'import_invalid_archive' | 'unavailable';
  /** The export kind; routes answer only for their own source. */
  kind?: StagedExportKind;
}

export interface ExportJobStatus extends ExportJobProgress {
  jobId: string;
  upload?: Pick<StagedJob, 'sizeBytes' | 'partBytes' | 'partCount' | 'received'>;
}

export interface ChatGptExportJobs {
  status(jobId: string): Promise<ExportJobStatus>;
  /** Assembles the uploaded parts and starts importing in the background. */
  start(jobId: string): Promise<ExportJobStatus>;
  cancel(jobId: string): Promise<void>;
  /** Restarts jobs that were importing when the gateway stopped. */
  resume(): Promise<number>;
  close(): Promise<void>;
}

const MAX_SUMMARIES = 32;
const PROGRESS_EVERY = 25;
const JOB_ID = /^[a-f0-9]{32}$/;

export function createChatGptExportJobs(options: {
  staging: ImportStaging;
  publisher: Pick<LocalChatImportPublisher, 'publishProjected'>;
  ownerId: string;
  capture?: (event: string, properties: Record<string, string | number | boolean>) => void;
  log?: (message: string) => void;
}): ChatGptExportJobs {
  const log = options.log ?? ((message: string) => console.warn(message));
  const running = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const summaries = new Map<string, ExportJobProgress>();
  let closed = false;

  const progressPath = (jobId: string) => join(options.staging.root, jobId, 'progress.json');

  async function readProgress(jobId: string): Promise<ExportJobProgress | null> {
    try {
      return JSON.parse(await readFile(progressPath(jobId), 'utf8')) as ExportJobProgress;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async function writeProgress(jobId: string, progress: ExportJobProgress): Promise<void> {
    const temporary = `${progressPath(jobId)}.tmp`;
    await writeFile(temporary, JSON.stringify(progress), { mode: 0o600 });
    await rename(temporary, progressPath(jobId));
  }

  function remember(jobId: string, progress: ExportJobProgress): void {
    summaries.delete(jobId);
    summaries.set(jobId, progress);
    while (summaries.size > MAX_SUMMARIES) summaries.delete(summaries.keys().next().value!);
  }

  async function run(jobId: string, signal: AbortSignal): Promise<void> {
    const progress: ExportJobProgress = { state: 'importing', imported: 0, deduplicated: 0, failed: 0 };
    const owner = { type: 'personal' as const, ownerId: options.ownerId };
    let kind: StagedExportKind = 'chatgpt_export';
    try {
      const path = await options.staging.archivePath(jobId);
      kind = (await options.staging.status(jobId)).kind;
      progress.kind = kind;
      const harness = EXPORT_HARNESS[kind];
      await writeProgress(jobId, progress);
      let seen = 0;
      for await (const conversation of readChatExport(path, { signal, kind })) {
        if (signal.aborted) break;
        try {
          const result = await options.publisher.publishProjected(owner, {
            harness, sourceId: chatgptSourceUuid(conversation.sourceId), sourceHash: conversation.sourceHash,
            title: conversation.title, rawSize: Math.max(1, conversation.messages.reduce((sum, message) => sum + message.text.length, 0)),
            events: projectChatGptConversation(conversation, harness), signal,
          });
          if (result.deduplicated) progress.deduplicated += 1;
          else progress.imported += 1;
        } catch (error: unknown) {
          if (signal.aborted) break;
          progress.failed += 1;
          log(`[growth] export conversation import failed: ${error instanceof Error ? error.name : 'unknown'}`);
        }
        seen += 1;
        if (seen % PROGRESS_EVERY === 0) await writeProgress(jobId, progress);
      }
      if (signal.aborted) return;
      progress.state = 'done';
    } catch (error: unknown) {
      if (signal.aborted) return;
      progress.state = 'failed';
      progress.errorCode = error instanceof ChatGptExportError ? error.code : 'unavailable';
      log(`[growth] export import failed: ${error instanceof Error ? error.name : 'unknown'}`);
    }
    progress.kind = kind;
    remember(jobId, progress);
    options.capture?.('matrix_chat_import_completed', {
      source: kind, state: progress.state, imported: progress.imported, deduplicated: progress.deduplicated, failed: progress.failed,
    });
    // The staged archive is removed once the job ends, done or failed.
    await rm(join(options.staging.root, jobId), { recursive: true, force: true });
  }

  function launch(jobId: string): void {
    if (closed || running.has(jobId)) return;
    const controller = new AbortController();
    const done = run(jobId, controller.signal).catch((error: unknown) => {
      log(`[growth] chatgpt export job stopped: ${error instanceof Error ? error.name : 'unknown'}`);
    }).finally(() => { running.delete(jobId); });
    running.set(jobId, { controller, done });
  }

  return {
    async status(jobId) {
      if (!JOB_ID.test(jobId)) throw new ImportStagingError('not_found');
      const summary = summaries.get(jobId);
      if (summary && !running.has(jobId)) return { jobId, ...summary };
      const upload = await options.staging.status(jobId);
      const progress = await readProgress(jobId);
      return {
        jobId, ...(progress ?? { state: 'uploading' as const, imported: 0, deduplicated: 0, failed: 0 }), kind: upload.kind,
        upload: { sizeBytes: upload.sizeBytes, partBytes: upload.partBytes, partCount: upload.partCount, received: upload.received },
      };
    },

    async start(jobId) {
      await options.staging.assemble(jobId);
      const { kind } = await options.staging.status(jobId);
      if (!running.has(jobId)) {
        options.capture?.('matrix_chat_import_started', { source: kind });
        await writeProgress(jobId, { state: 'importing', imported: 0, deduplicated: 0, failed: 0, kind });
        launch(jobId);
      }
      return { jobId, state: 'importing', imported: 0, deduplicated: 0, failed: 0, kind };
    },

    async cancel(jobId) {
      const active = running.get(jobId);
      if (active) {
        active.controller.abort();
        await active.done;
      }
      remember(jobId, { state: 'cancelled', imported: 0, deduplicated: 0, failed: 0 });
      await options.staging.cancel(jobId).catch((error: unknown) => {
        if (!(error instanceof ImportStagingError && error.code === 'not_found')) throw error;
      });
    },

    async resume() {
      let names: string[];
      try {
        names = await readdir(options.staging.root);
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
        throw error;
      }
      let resumed = 0;
      for (const name of names) {
        if (!JOB_ID.test(name)) continue;
        const progress = await readProgress(name);
        if (progress?.state !== 'importing') continue;
        launch(name);
        resumed += 1;
      }
      return resumed;
    },

    async close() {
      closed = true;
      const active = [...running.values()];
      for (const job of active) job.controller.abort();
      await Promise.all(active.map((job) => job.done));
    },
  };
}
