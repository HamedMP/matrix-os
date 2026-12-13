import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ZodType } from 'zod/v4';
import { appOsFailure } from '@matrix-os/contracts/app-os';
import {
  StudioSpaceListInputSchema, StudioSpaceListResultSchema, StudioSpaceMembersInputSchema,
  StudioSpaceMembersResultSchema, StudioSpacePinInputSchema,
} from '@matrix-os/contracts/studio';
import { AccountDeletionAdmissionError, withAccountDeletionAdmission } from '../account-deletion/admission.js';
import { readOwnedJson } from '../owned-machines/machine-routes.js';
import { resolveStudioOwner, type StudioOwnerSessionOptions } from '../studio-owner-session.js';
import { createStudioSpacesRepository } from './repository.js';

const MAX_BODY_BYTES = 32 * 1024;

export function createStudioSpacesOwnerRoutes(deps: StudioOwnerSessionOptions & {
  env: NodeJS.ProcessEnv;
  applyNoStoreHeaders: (c: Context) => void;
  logRouteError: (route: string, error: unknown) => void;
}) {
  const app = new Hono();
  const repository = createStudioSpacesRepository(deps.db.kysely);
  const limit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => {
    deps.applyNoStoreHeaders(c);
    return c.json(appOsFailure('too_large'), 413);
  } });
  function bind<I>(
    op: string, schema: ZodType<I>, write: boolean,
    handle: (c: Context, owner: string, input: I) => Promise<Response>,
  ) {
    const path = `/api/v1/studio.spaces.${op}`;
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

  bind('list', StudioSpaceListInputSchema, false, async (c, owner) =>
    c.json({ ok: true, result: StudioSpaceListResultSchema.parse({ spaces: await repository.list(owner) }) }));
  bind('members', StudioSpaceMembersInputSchema, false, async (c, owner, { items }) =>
    c.json({ ok: true, result: StudioSpaceMembersResultSchema.parse({ memberships: await repository.members(owner, items) }) }));
  bind('update', StudioSpacePinInputSchema, true, async (c, owner, input) => {
    const result = await withAccountDeletionAdmission(deps.db, owner, (trx) =>
      repository.pin(trx.executor, owner, input), deps.env);
    if (result.status === 'ok') return c.json({ ok: true, result: result.value });
    if (result.status === 'not_found') return c.json(appOsFailure('not_found'), 404);
    if (result.status === 'conflict') return c.json(appOsFailure('conflict'), 409);
    throw new Error('Unexpected Studio Space pin result');
  });
  return app;
}
