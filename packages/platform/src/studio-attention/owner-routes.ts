import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ZodType } from 'zod/v4';
import { appOsFailure } from '@matrix-os/contracts/app-os';
import {
  AttentionCountsInputSchema, AttentionCountsOutputSchema, AttentionGetInputSchema, AttentionGetOutputSchema,
  AttentionListInputSchema, AttentionListOutputSchema, AttentionSetInputSchema, AttentionSetOutputSchema,
  AttentionUndoInputSchema, AttentionUndoOutputSchema,
} from '@matrix-os/contracts/studio';
import { AccountDeletionAdmissionError, withAccountDeletionAdmission } from '../account-deletion/admission.js';
import { readOwnedJson } from '../owned-machines/machine-routes.js';
import { resolveStudioOwner, type StudioOwnerSessionOptions } from '../studio-owner-session.js';
import { createStudioAttentionRepository } from './repository.js';

const MAX_BODY_BYTES = 320 * 1024;

export function createStudioAttentionOwnerRoutes(deps: StudioOwnerSessionOptions & {
  env: NodeJS.ProcessEnv;
  applyNoStoreHeaders: (c: Context) => void;
  logRouteError: (route: string, error: unknown) => void;
}) {
  const app = new Hono();
  const repository = createStudioAttentionRepository(deps.db.kysely, {
    withOwnerWrite: (owner, write) =>
      withAccountDeletionAdmission(deps.db, owner, (trx) => write(trx.executor), deps.env),
  });
  const limit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => {
    deps.applyNoStoreHeaders(c);
    return c.json(appOsFailure('too_large'), 413);
  } });
  function bind<I>(
    op: string, schema: ZodType<I>, write: boolean,
    handle: (c: Context, owner: string, input: I) => Promise<Response>,
  ) {
    const path = `/api/v1/studio.attention.${op}`;
    app.post(path, limit, async (c) => {
      deps.applyNoStoreHeaders(c);
      try {
        const owner = await resolveStudioOwner(c, deps, write);
        if (!owner) return c.json(appOsFailure('denied'), 401);
        const input = schema.safeParse(await readOwnedJson(c));
        if (!input.success) return c.json(appOsFailure('invalid_request'), 400);
        await deps.db.ready;
        return await handle(c, owner, input.data);
      } catch (error: unknown) {
        if (error instanceof AccountDeletionAdmissionError) return c.json(appOsFailure('conflict'), 409);
        deps.logRouteError(path, error);
        return c.json(appOsFailure('unavailable'), 503);
      }
    });
  }

  bind('get', AttentionGetInputSchema, false, async (c, owner, { items }) =>
    c.json({ ok: true, result: AttentionGetOutputSchema.parse({ states: await repository.get(owner, items) }) }));
  bind('list', AttentionListInputSchema, false, async (c, owner, input) => {
    const page = await repository.list(owner, input);
    return page.status === 'ok'
      ? c.json({ ok: true, result: AttentionListOutputSchema.parse({ states: page.states, nextCursor: page.nextCursor }) })
      : c.json(appOsFailure('invalid_request'), 400);
  });
  bind('counts', AttentionCountsInputSchema, false, async (c, owner) =>
    c.json({ ok: true, result: AttentionCountsOutputSchema.parse(await repository.counts(owner)) }));
  bind('set', AttentionSetInputSchema, true, async (c, owner, input) => {
    const result = await repository.set(owner, input);
    return result.status === 'committed'
      ? c.json({ ok: true, result: AttentionSetOutputSchema.parse({ state: result.state, eventId: result.eventId }) })
      : c.json(appOsFailure('invalid_request'), 400);
  });
  bind('undo', AttentionUndoInputSchema, true, async (c, owner, { eventId }) => {
    const result = await repository.undo(owner, eventId);
    if (result.status === 'conflict') return c.json(appOsFailure('conflict'), 409);
    if (result.status === 'not_found') return c.json(appOsFailure('not_found'), 404);
    return c.json({ ok: true, result: AttentionUndoOutputSchema.parse({ state: result.state, eventId: result.eventId }) });
  });
  return app;
}
