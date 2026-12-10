import type { Context, Hono, Next } from 'hono';
import type { Kysely } from 'kysely';
import { GROWTH_ERROR_MESSAGES, type CreditState, type MilestoneList } from '@matrix-os/contracts/growth';
import { getOptionalRequestPrincipal, isRequestPrincipalError, requireRequestPrincipal } from '../request-principal.js';
import { createGrowthGate, growthUmbrellaOn, type FeatureGatePort } from './flags.js';
import { bootstrapGrowthMilestones, createMilestoneOutbox, type MilestoneOutbox } from './milestone-outbox.js';
import { loadGrowthPlatformClient, type GrowthPlatformClient } from './platform-client.js';
import { attachActivationDetector, createActivationDetector } from './activation-detector.js';
import { bootstrapFirstRun, createFirstRunService } from './first-run.js';
import { registerRunShareRoutes, type ProductAnalytics } from './run-share-routes.js';
import { registerRunShareOperations } from './run-share-operations.js';
import { registerGrowthAvailability } from './availability-operation.js';
import { FirstRunStartRequestSchema, type FirstRunStartResponse } from '@matrix-os/contracts/growth';
import type { TerminalAgentServices } from '../terminal-agent/services.js';
import { bodyLimit } from 'hono/body-limit';
import { defineStudioV2Port, PRODUCT_ANALYTICS_PORT, type StudioV2ModuleContext, type StudioV2ModuleHandle } from '../server/studio-v2-startup.js';

/**
 * WS-16 gateway composition (spec 2793 §9): one call from `server.ts`, one
 * close in its shutdown path. With the Studio v2 growth umbrella off, or no
 * owner database, nothing is mounted and `close` is a no-op.
 */
export interface GatewayGrowth {
  /** Present when growth is on: the activation detector (B2) reports through it. */
  milestones?: MilestoneOutbox;
  /** Spendable AI credit in USD (promotional + add-on), or null when unknown or growth is off. Never a guess. */
  creditBalanceUsd?: () => Promise<number | null>;
  close(): Promise<void>;
}

export interface RegisterGrowthOptions {
  app: Hono<any>;
  db: Kysely<any> | null;
  env?: NodeJS.ProcessEnv;
  platform?: GrowthPlatformClient;
  /** Terminal agent services: the activation detector subscribes to their event hub (B2); Start opens tabs (B3). */
  terminals?: Pick<TerminalAgentServices, 'events' | 'status' | 'inputActivity'> & Partial<Pick<TerminalAgentServices, 'agents' | 'verbs'>> | null;
  homePath?: string;
  /** This computer's owner ids; default `MATRIX_USER_ID` and `MATRIX_CLERK_USER_ID`. Only they may use growth routes. */
  ownerIds?: readonly string[];
  /** D25: the WS-2 feature gate port, read lazily per request; absent means the MATRIX_FLAGS stub. */
  featureGate?: () => FeatureGatePort | null;
  /** Composer `gateway.productAnalytics` port, read lazily. */
  analytics?: () => ProductAnalytics | null;
  log?: (message: string) => void;
}

function unavailable() {
  return { error: GROWTH_ERROR_MESSAGES.unavailable, code: 'unavailable' as const };
}

export async function registerGrowth(options: RegisterGrowthOptions): Promise<GatewayGrowth> {
  const env = options.env ?? process.env;
  const log = options.log ?? ((message: string) => console.warn(message));
  // Without the WS-2 port, an env umbrella that is off keeps today's behaviour: nothing mounted.
  // With the port, routes mount and every request asks the gate (off answers 503).
  if (!options.featureGate && !growthUmbrellaOn(env)) return { async close() {} };
  // Growth is (or may be) on but its storage is missing or failed: answer 503, never 404.
  const mountUnavailable = (): GatewayGrowth => {
    for (const path of ['/api/growth/*', '/api/agent-runs/*', '/api/run-shares/*']) {
      options.app.all(path, (c) => c.json(unavailable(), 503));
    }
    return { async close() {} };
  };
  if (!options.db) {
    log('[growth] no database; growth routes answer 503');
    return mountUnavailable();
  }
  const growthEnabled = createGrowthGate({ env, ...(options.featureGate ? { port: options.featureGate } : {}), log });
  try {
    await bootstrapGrowthMilestones(options.db);
    await bootstrapFirstRun(options.db);
  } catch (error: unknown) {
    log(`[growth] milestone outbox bootstrap failed: ${error instanceof Error ? error.name : 'unknown'}`);
    return mountUnavailable();
  }
  const platform = options.platform ?? loadGrowthPlatformClient(env);
  const milestones = createMilestoneOutbox({ db: options.db, platform, log });
  const sleepMinutes = Number(env.MATRIX_FREE_SLEEP_AFTER_MINUTES);
  const agents = options.terminals?.agents;
  const firstRun = createFirstRunService({
    db: options.db, platform, homePath: options.homePath ?? env.MATRIX_HOME ?? '/home/matrix/home',
    run: agents ? (input) => agents.run(input) : undefined,
    ...(Number.isInteger(sleepMinutes) && sleepMinutes > 0 && sleepMinutes <= 10_080 ? { sleepAfterMinutes: sleepMinutes } : {}),
  });
  milestones.start();
  const detach = options.terminals ? attachActivationDetector(options.terminals.events, createActivationDetector({
    report: (report, tab) => {
      void growthEnabled().then((on) => (on ? milestones.enqueue(report, tab) : undefined)).catch((error: unknown) => {
        log(`[growth] milestone enqueue failed: ${error instanceof Error ? error.name : 'unknown'}`);
      });
    },
    onActiveDay: (day) => {
      void growthEnabled().then((on) => (on ? milestones.enqueue({
        milestone: 'active_day', runRef: `day-${day}`, occurredAt: new Date().toISOString(),
      }) : undefined)).catch((error: unknown) => {
        log(`[growth] active day enqueue failed: ${error instanceof Error ? error.name : 'unknown'}`);
      });
    },
    evidence: {
      sentAt: (ref) => options.terminals?.status.sentAt?.(ref),
      lastInputAt: (ref) => options.terminals?.inputActivity.lastInputAt(ref),
    },
  }), log) : undefined;

  const gated = async (c: Context, next: Next) => {
    if (!await growthEnabled()) return c.json(unavailable(), 503);
    await next();
  };
  // Every growth route is for this computer's owner. A collaborator can authenticate to a shared
  // runtime, so a principal alone is not enough: anyone else gets 403 before a handler reads anything.
  // With no owner configured, only the unauthenticated local-development principal passes.
  const ownerIds = options.ownerIds ?? [env.MATRIX_USER_ID, env.MATRIX_CLERK_USER_ID].filter((id): id is string => Boolean(id));
  const ownerOnly = async (c: Context, next: Next) => {
    let principal: ReturnType<typeof getOptionalRequestPrincipal>;
    try {
      principal = getOptionalRequestPrincipal(c);
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      principal = null;
    }
    // No principal: the handler answers 401.
    if (principal && !(ownerIds.length > 0 ? ownerIds.includes(principal.userId) : principal.source === 'dev-default')) {
      return c.json({ error: GROWTH_ERROR_MESSAGES.forbidden, code: 'forbidden' }, 403);
    }
    await next();
  };
  for (const path of ['/api/growth/*', '/api/agent-runs/*', '/api/run-shares/*']) options.app.use(path, gated, ownerOnly);

  const owner = (c: Parameters<typeof requireRequestPrincipal>[0]) => {
    try {
      requireRequestPrincipal(c);
      return true;
    } catch (error: unknown) {
      void error;
      return false;
    }
  };

  // 81.5: the confirmed activation not yet celebrated. Never a celebration without a platform `firstTime`.
  options.app.get('/api/growth/celebration', async (c) => {
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    try {
      return c.json({ celebration: await milestones.pendingCelebration() });
    } catch (error: unknown) {
      log(`[growth] celebration read failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });
  const smallBody = bodyLimit({ maxSize: 2 * 1024,
    onError: (c) => c.json({ error: GROWTH_ERROR_MESSAGES.invalid_request, code: 'invalid_request' }, 400) });
  const ownerId = (c: Parameters<typeof requireRequestPrincipal>[0]) => requireRequestPrincipal(c).userId;

  // Surfaces probe this before showing Studio v2 growth UI (e.g. the 3g.7 source list); 404 means off.
  options.app.get('/api/growth/enabled', (c) => (owner(c)
    ? c.json({ enabled: true, exportImports: false })
    : c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401)));

  // C1 "Share what it did" (R-SHR-1..3).
  const reviews = registerRunShareRoutes({
    app: options.app, owner, milestones, platform, terminals: options.terminals, log,
    ...(options.analytics ? { analytics: options.analytics } : {}),
    homePath: options.homePath ?? env.MATRIX_HOME ?? '/home/matrix/home',
  });

  // 81.8 credit state (R-CR-5, R-CR-6): proxied from the platform, cached 5 s.
  let credit: { at: number; body: CreditState } | undefined;
  async function cachedCreditState(): Promise<CreditState> {
    if (!credit || Date.now() - credit.at > 5_000) credit = { at: Date.now(), body: await platform!.creditState!() };
    return credit.body;
  }
  async function creditBalanceUsd(): Promise<number | null> {
    if (!platform?.creditState || !await growthEnabled()) return null;
    try {
      const state = await cachedCreditState();
      return (state.promotionalRemainingMicrousd + state.addonRemainingMicrousd) / 1_000_000;
    } catch (error: unknown) {
      log(`[growth] credit balance unknown: ${error instanceof Error ? error.name : 'unknown'}`);
      return null;
    }
  }
  options.app.get('/api/growth/credit-state', async (c) => {
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    if (!platform?.creditState) return c.json(unavailable(), 503);
    try {
      return c.json(await cachedCreditState());
    } catch (error: unknown) {
      log(`[growth] credit state failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });

  // 81.4 first-run card (R-FR-1..5).
  options.app.get('/api/growth/first-run', async (c) => {
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    try {
      return c.json(await firstRun.state(ownerId(c)));
    } catch (error: unknown) {
      log(`[growth] first-run read failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });
  options.app.post('/api/growth/first-run/dismiss', smallBody, async (c) => {
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    try {
      await firstRun.dismiss(ownerId(c));
      return c.body(null, 204);
    } catch (error: unknown) {
      log(`[growth] first-run dismiss failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });
  options.app.post('/api/growth/first-run/reopen', smallBody, async (c) => {
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    try {
      await firstRun.reopen(ownerId(c));
      return c.body(null, 204);
    } catch (error: unknown) {
      log(`[growth] first-run reopen failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });
  options.app.post('/api/growth/first-run/start', smallBody, async (c) => {
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    let raw: unknown;
    try { raw = await c.req.json(); } catch (error: unknown) {
      void error;
      return c.json({ error: GROWTH_ERROR_MESSAGES.invalid_request, code: 'invalid_request' }, 400);
    }
    const parsed = FirstRunStartRequestSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: GROWTH_ERROR_MESSAGES.invalid_request, code: 'invalid_request' }, 400);
    try {
      const body: FirstRunStartResponse = { ref: await firstRun.start(parsed.data.harness) };
      return c.json(body, 201);
    } catch (error: unknown) {
      log(`[growth] first-run start failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });

  options.app.post('/api/growth/celebration/ack', smallBody, async (c) => {
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    try {
      await milestones.acknowledgeCelebration();
      return c.body(null, 204);
    } catch (error: unknown) {
      log(`[growth] celebration ack failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });

  options.app.get('/api/growth/milestones', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    try {
      if (!platform?.listOwnerMilestones) return c.json(unavailable(), 503);
      const [durable, local] = await Promise.all([platform.listOwnerMilestones(), milestones.list()]);
      const body: MilestoneList = { milestones: durable, recentConfirmations: local.milestones, pending: local.pending };
      return c.json(body);
    } catch (error: unknown) {
      log(`[growth] milestone list failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });

  const stopGrowthAvailability = registerGrowthAvailability({ env, ownerIds, enabled: growthEnabled });
  const stopRunShareOperations = registerRunShareOperations({ ownerIds, enabled: growthEnabled, platform, reviews, log });
  return {
    milestones,
    creditBalanceUsd,
    async close() {
      stopRunShareOperations();
      stopGrowthAvailability();
      detach?.();
      await milestones.close();
    },
  };
}

const FEATURE_GATE_PORT = defineStudioV2Port<FeatureGatePort>('public-api.featureGate');
/** Spendable AI credit for other modules (D20): null when unknown, never a guess. */
export const CREDIT_STATE_PORT = defineStudioV2Port<{ balanceUsd(): Promise<number | null> }>('growth.creditState');

/** Studio v2 composer entry (D18): mounts growth from `STUDIO_V2_MODULES`, closed in reverse order. */
export async function startGrowthStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const growth = await registerGrowth({
    app: ctx.app, db: ctx.chatKysely, env: ctx.env as NodeJS.ProcessEnv, terminals: ctx.terminalAgents, homePath: ctx.homePath,
    // The browser principal is the Clerk id, which can differ from MATRIX_USER_ID: both name the owner.
    ownerIds: [...new Set([...ctx.ownerIds, ctx.env.MATRIX_USER_ID, ctx.env.MATRIX_CLERK_USER_ID].filter((id): id is string => Boolean(id)))],
    featureGate: () => ctx.ports.get(FEATURE_GATE_PORT),
    analytics: () => ctx.ports.get(PRODUCT_ANALYTICS_PORT),
  });
  // D20: WS-15 offers the Credit option only while this port is present.
  if (growth.creditBalanceUsd) ctx.ports.provide(CREDIT_STATE_PORT, { balanceUsd: growth.creditBalanceUsd });
  return { close: () => growth.close() };
}
