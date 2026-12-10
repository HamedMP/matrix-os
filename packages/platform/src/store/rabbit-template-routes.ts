import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import {
  RABBIT_TEMPLATE_MAX_BYTES, RabbitTemplateMachinePublishSchema, RabbitTemplateMachineResolveSchema, RabbitTemplateSlugSchema,
} from '@matrix-os/contracts/rabbits';
import { StoreError } from '@matrix-os/contracts/store';
import { AccountDeletionAdmissionError } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';
import { hasVerifiedClerkBrowserSession, type ClerkAuth } from '../clerk-auth.js';
import { createBoundedRateLimiter, runtimeSelectionSourceKey } from '../request-admission.js';
import { authenticateStoreMachine, type StoreMachine } from './machine-auth.js';
import { createRabbitTemplateRepository, type RabbitTemplatePolicy } from './rabbit-template-repository.js';
import { mapPlatformStoreError } from './routes.js';

export interface StoreRabbitTemplateOptions extends RabbitTemplatePolicy {
  clerkAuth?: Pick<ClerkAuth, 'extractToken' | 'verify'>;
}

interface RouteOptions {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  platformSecret: string;
  edgeSecret?: string;
  policy: StoreRabbitTemplateOptions;
  open(): Promise<boolean>;
  publishEnabled(ownerId: string): Promise<boolean>;
}

type MachineContext = { Variables: { storeMachine: StoreMachine } };
type CreatorContext = { Variables: { storeCreator: string } };
const PublishSize = RABBIT_TEMPLATE_MAX_BYTES + 2 * 1024;
const SmallBodySize = 1024;
const InventoryQuerySchema = z.strictObject({
  limit: z.string().regex(/^[1-9][0-9]?$/).transform(Number).pipe(z.number().max(50)).default(25),
  cursor: RabbitTemplateSlugSchema.optional(),
});
const PublishPath = '/rabbit-templates/publish';
const ResolvePath = '/rabbit-templates/resolve';
const InventoryPath = '/rabbit-templates/links';

function privateResponse(c: Context): void {
  c.header('Cache-Control', 'private, no-store');
  c.header('CDN-Cache-Control', 'no-store');
}

function limitedBody(maxSize: number) {
  return bodyLimit({ maxSize, onError: c => mapPlatformStoreError(c, new StoreError('too_large')) });
}

async function parseBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new StoreError('invalid_request');
    throw error;
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new StoreError('invalid_request');
  return parsed.data;
}

function routeError(c: Context, error: unknown): Response {
  return mapPlatformStoreError(c, error instanceof AccountDeletionAdmissionError ? new StoreError('not_found') : error);
}

export function createRabbitTemplateRoutes(options: RouteOptions) {
  const repository = createRabbitTemplateRepository(options.db, options.policy, options.env);
  const machineRoutes = new Hono<MachineContext>();
  const creatorRoutes = new Hono<CreatorContext>();
  const limiter = createBoundedRateLimiter(120);
  const clerk = options.policy.clerkAuth;
  const now = options.policy.now ?? (() => new Date());

  const requireMachine: MiddlewareHandler<MachineContext> = async (c, next) => {
    privateResponse(c);
    try {
      if (!limiter.check(`machine:${runtimeSelectionSourceKey(c, options.edgeSecret)}`)) throw new StoreError('busy');
      if (c.req.queries('runtimeSlot')?.length !== 1) throw new StoreError('not_found');
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
      c.set('storeMachine', machine);
    } catch (error) {
      if (error instanceof StoreError && (error.code === 'forbidden' || error.code === 'invalid_request')) {
        return routeError(c, new StoreError('not_found'));
      }
      return routeError(c, error);
    }
    await next();
  };
  const requireCreator: MiddlewareHandler<CreatorContext> = async (c, next) => {
    privateResponse(c);
    if (!limiter.check(`creator:${runtimeSelectionSourceKey(c, options.edgeSecret)}`)) return routeError(c, new StoreError('busy'));
    try {
      const token = clerk?.extractToken(c.req.header('authorization'), c.req.header('cookie'));
      const proof = token ? await clerk?.verify(token) : undefined;
      if (!proof?.userId || !hasVerifiedClerkBrowserSession(proof, proof.userId, Math.floor(now().getTime() / 1000))) {
        return c.json({ error: 'unauthorized' }, 401);
      }
      c.set('storeCreator', proof.userId);
    } catch (error) { return routeError(c, error); }
    await next();
  };

  machineRoutes.post(PublishPath, requireMachine, async (c, next) => {
    try {
      if (!await options.publishEnabled(c.get('storeMachine').ownerId)) throw new StoreError('paused');
    } catch (error) { return routeError(c, error); }
    await next();
  }, limitedBody(PublishSize), async c => {
    try {
      const machine = c.get('storeMachine');
      const request = await parseBody(c, RabbitTemplateMachinePublishSchema);
      if (request.runtimeSlot !== machine.runtimeSlot) throw new StoreError('not_found');
      const { link, created } = await repository.publish(machine, request, c.req.raw.signal);
      return c.json({ link }, created ? 201 : 200);
    } catch (error) { return routeError(c, error); }
  });

  machineRoutes.post(ResolvePath, requireMachine, limitedBody(SmallBodySize), async c => {
    try {
      if (!await options.open()) throw new StoreError('paused');
      const machine = c.get('storeMachine');
      const request = await parseBody(c, RabbitTemplateMachineResolveSchema);
      if (request.runtimeSlot !== machine.runtimeSlot) throw new StoreError('not_found');
      return c.json({ version: await repository.resolve(machine, request.slug) });
    } catch (error) { return routeError(c, error); }
  });

  // Creators can inspect and revoke their own links during a Store rollout pause.
  creatorRoutes.get(InventoryPath, requireCreator, async c => {
    try {
      const query = InventoryQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new StoreError('invalid_request');
      return c.json(await repository.list(c.get('storeCreator'), query.data.limit, query.data.cursor));
    } catch (error) { return routeError(c, error); }
  });

  creatorRoutes.delete(`${InventoryPath}/:slug`, requireCreator, limitedBody(SmallBodySize), async c => {
    try {
      const slug = RabbitTemplateSlugSchema.safeParse(c.req.param('slug'));
      if (!slug.success) throw new StoreError('not_found');
      await repository.revoke(c.get('storeCreator'), slug.data);
      return c.body(null, 204);
    } catch (error) { return routeError(c, error); }
  });

  return { machineRoutes, creatorRoutes };
}
