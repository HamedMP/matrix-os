/**
 * Export upload and import routes for ChatGPT (`/api/chats/imports/chatgpt`)
 * and Claude (`/api/chats/imports/claude`) exports (spec 2793 D2, R-IMP-1,
 * R-IMP-3). Parts go straight to this computer's disk (`bodyLimit` 8 MiB
 * each), never to the object store; growth off answers 503; only the runtime
 * owner may use them; each source sees only its own jobs.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { GROWTH_ERROR_MESSAGES } from '@matrix-os/contracts/growth';
import type { ChatGptExportJobs } from './export-jobs.js';
import { IMPORT_PART_BYTES, ImportStagingError, type ImportStaging } from './staging.js';

const JobId = z.string().regex(/^[a-f0-9]{32}$/);
const PartIndex = z.coerce.number().int().min(0).max(1_000);
const BeginBody = z.strictObject({ sizeBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) });
const EXPORT_SOURCES = [
  { segment: 'chatgpt', kind: 'chatgpt_export' },
  { segment: 'claude', kind: 'claude_export' },
  { segment: 'gemini', kind: 'gemini_takeout' },
] as const;

type Code = 'unauthorized' | 'not_found' | 'invalid_request' | 'busy' | 'import_too_large' | 'import_disk_full' | 'import_invalid_archive' | 'unavailable';
const STATUS: Record<Code, 400 | 401 | 404 | 413 | 429 | 503 | 507> = {
  unauthorized: 401, not_found: 404, invalid_request: 400, busy: 429, import_too_large: 413, import_disk_full: 507,
  import_invalid_archive: 400, unavailable: 503,
};
const MESSAGES: Record<Code, string> = {
  unauthorized: GROWTH_ERROR_MESSAGES.unauthorized, not_found: 'Import not found.', invalid_request: 'Invalid import request.',
  busy: 'Too many imports are running. Try again soon.', import_too_large: GROWTH_ERROR_MESSAGES.import_too_large,
  import_disk_full: GROWTH_ERROR_MESSAGES.import_disk_full, import_invalid_archive: GROWTH_ERROR_MESSAGES.import_invalid_archive,
  unavailable: GROWTH_ERROR_MESSAGES.unavailable,
};

export function createChatGptExportRoutes(options: {
  staging: ImportStaging | null;
  jobs: ChatGptExportJobs | null;
  /** Growth gate, read on every request. */
  enabled: () => Promise<boolean>;
  /** The request's owner id, or null when it is not this computer's owner. */
  owner: (c: Context) => string | null;
  log?: (message: string) => void;
}): Hono {
  const log = options.log ?? ((message: string) => console.warn(message));
  const routes = new Hono();
  const fail = (c: Context, code: Code) => c.json({ error: MESSAGES[code], code }, STATUS[code]);
  const small = bodyLimit({ maxSize: 2 * 1024, onError: (c) => fail(c, 'invalid_request') });
  const part = bodyLimit({ maxSize: IMPORT_PART_BYTES, onError: (c) => fail(c, 'import_too_large') });

  function mapError(c: Context, error: unknown): Response {
    if (error instanceof ImportStagingError) return fail(c, error.code);
    log(`[growth] chatgpt import request failed: ${error instanceof Error ? error.name : 'unknown'}`);
    return fail(c, 'unavailable');
  }

  async function guard(c: Context, next: () => Promise<void>): Promise<Response | void> {
    if (!await options.enabled() || !options.staging || !options.jobs) return fail(c, 'unavailable');
    if (!options.owner(c)) return fail(c, 'unauthorized');
    await next();
  }
  for (const source of EXPORT_SOURCES) registerSource(source);
  return routes;

  /** One route set per export source; a source only answers for jobs of its own kind. */
  function registerSource({ segment, kind }: (typeof EXPORT_SOURCES)[number]): void {
  const base = `/api/chats/imports/${segment}`;
  routes.use(base, async (c, next) => guard(c, next));
  routes.use(`${base}/*`, async (c, next) => guard(c, next));
  const ownJob = async (jobId: string): Promise<boolean> => (await options.jobs!.status(jobId)).kind === kind;

  routes.post(base, small, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch (error: unknown) {
      void error;
      return fail(c, 'invalid_request');
    }
    const body = BeginBody.safeParse(raw);
    if (!body.success) return fail(c, 'invalid_request');
    try {
      const job = await options.staging!.begin({ ...body.data, kind });
      return c.json({ jobId: job.jobId, partBytes: job.partBytes, partCount: job.partCount, received: job.received }, 201);
    } catch (error: unknown) {
      return mapError(c, error);
    }
  });

  routes.put(`${base}/:jobId/parts/:index`, part, async (c) => {
    const jobId = JobId.safeParse(c.req.param('jobId'));
    const index = PartIndex.safeParse(c.req.param('index'));
    if (!jobId.success) return fail(c, 'not_found');
    if (!index.success || !c.req.raw.body) return fail(c, 'invalid_request');
    try {
      if (!await ownJob(jobId.data)) return fail(c, 'not_found');
      const job = await options.staging!.putPart(jobId.data, index.data, c.req.raw.body);
      return c.json({ received: job.received, partCount: job.partCount });
    } catch (error: unknown) {
      return mapError(c, error);
    }
  });

  routes.get(`${base}/:jobId`, async (c) => {
    const jobId = JobId.safeParse(c.req.param('jobId'));
    if (!jobId.success) return fail(c, 'not_found');
    try {
      const status = await options.jobs!.status(jobId.data);
      return status.kind === kind ? c.json(status) : fail(c, 'not_found');
    } catch (error: unknown) {
      return mapError(c, error);
    }
  });

  routes.post(`${base}/:jobId/complete`, small, async (c) => {
    const jobId = JobId.safeParse(c.req.param('jobId'));
    if (!jobId.success) return fail(c, 'not_found');
    try {
      if (!await ownJob(jobId.data)) return fail(c, 'not_found');
      return c.json(await options.jobs!.start(jobId.data), 202);
    } catch (error: unknown) {
      return mapError(c, error);
    }
  });

  routes.delete(`${base}/:jobId`, small, async (c) => {
    const jobId = JobId.safeParse(c.req.param('jobId'));
    if (!jobId.success) return fail(c, 'not_found');
    try {
      if (!await ownJob(jobId.data)) return fail(c, 'not_found');
      await options.jobs!.cancel(jobId.data);
      return c.body(null, 204);
    } catch (error: unknown) {
      return mapError(c, error);
    }
  });
  }
}
