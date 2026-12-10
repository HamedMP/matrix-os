import type { Context, Hono } from 'hono';
import type { MatrixTelemetryEvent } from '@matrix-os/observability/events';
import { loadPilotCohortPolicy } from '@matrix-os/contracts';
import { getPostHogConfig } from '@matrix-os/observability';
import type { PlatformDB } from '../db.js';
import type { AiFundedPromotionalGrantConfig } from '../ai-funded-policy-routes.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { createClerkVerifiedEmailReader } from './clerk-email.js';
import { loadGrowthConfig } from './config.js';
import { createGrowthGates } from './flags.js';
import { ensureFreeRegion } from './regions-repository.js';
import { createWaitlistRoutes, type GrowthTelemetry } from './waitlist-routes.js';
import { createClaimRoutes } from './claim-routes.js';
import { createCampaignOperatorRoutes } from './campaign-operator-routes.js';
import { seedFigmaFreeAiPolicy } from './campaign-seed.js';
import { createMilestoneAnalyticsSender, dispatchMilestoneAnalytics } from './milestone-analytics.js';
import { setFreeAiPolicyGate } from './free-ai-policy.js';
import { createMilestoneRuntimeRoutes } from './milestone-runtime-routes.js';
import { createGmailGrantRoutes } from './gmail-grant-routes.js';
import { pruneMilestoneReceipts } from './milestone-repository.js';
import { createRuntimeStateRoutes } from './runtime-state-routes.js';
import { createCreditStateRoutes } from './credit-state.js';
import { createRunShareRoutes } from './run-shares.js';
import { createReferralRoutes, settlePendingReferrals } from './referral-routes.js';
import { settleReferralRewards } from './referrals.js';
import type { CampaignLedgerGrant } from './campaign-claim.js';
import { releaseExpiredHolds } from './holds-repository.js';
import { paceInvites } from './invite-pacer.js';
import { sendDueInvites } from './outbox-sender.js';
import { pruneWaitlistHistory } from './retention.js';
import type { GrowthMailer } from './growth-mailer.js';
import { startGrowthWorkers, type GrowthWorker, type RunningWorkers } from './workers.js';

/**
 * WS-16 platform composition (spec 2793 §9): one call from `main.ts`. With the
 * Studio v2 growth umbrella off, nothing is mounted and nothing is seeded, so
 * behaviour is exactly today's.
 */
export interface RegisterGrowthDeps {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  resolveUserId: (c: Context) => Promise<string | null>;
  capture?: (event: MatrixTelemetryEvent, properties: Record<string, string | number | boolean>, options: { distinctId: string }) => void;
  flags?: ServerFeatureFlags;
  legacyPromotion?: AiFundedPromotionalGrantConfig;
  /** The funded AI repository: campaign grants (referrals) go through its ledger. */
  fundedRepository?: { grantCreditInTransaction: CampaignLedgerGrant };
  log?: (message: string) => void;
}

export function registerGrowthRoutes(app: Hono<any>, deps: RegisterGrowthDeps) {
  const log = deps.log ?? ((message: string) => console.warn(message));
  const gates = createGrowthGates({ env: deps.env, ...(deps.flags ? { flags: deps.flags } : {}) });
  if (!gates.umbrellaOn) return;
  const loaded = loadGrowthConfig(deps.env);
  if (!loaded.ok) {
    log(`[growth] disabled; invalid settings: ${loaded.invalid.join(', ')}`);
    return;
  }
  const { config } = loaded;
  // Seed once; an existing (staff-edited) region row is kept. Failures are
  // logged and leave the routes answering 404 for the region, never crashing startup.
  void ensureFreeRegion(deps.db, { ...config.defaultRegion, cap: config.defaultRegionCap }).catch((error: unknown) => {
    log(`[growth] region seed failed: ${error instanceof Error ? error.name : 'unknown'}`);
  });
  const maxProvisionAttempts = Number(deps.env.CUSTOMER_VPS_MAX_PROVISION_ATTEMPTS) || undefined;
  const telemetry = telemetryFor(deps.capture);
  app.route('/', createWaitlistRoutes({
    db: deps.db, config, gates, resolveUserId: deps.resolveUserId,
    ...(config.clerkSecretKey ? { emails: createClerkVerifiedEmailReader({ secretKey: config.clerkSecretKey }) } : {}),
    ...(telemetry ? { telemetry } : {}),
    ...(maxProvisionAttempts ? { maxProvisionAttempts } : {}),
  }));
  let referralSummary: ReturnType<typeof createReferralRoutes>['readSummary'] | undefined;
  if (deps.env.PLATFORM_SECRET) {
    const grant = deps.fundedRepository?.grantCreditInTransaction;
    app.route('/', createGmailGrantRoutes({ db: deps.db, platformSecret: deps.env.PLATFORM_SECRET, gates, pilot: loadPilotCohortPolicy(deps.env) }));
    app.route('/', createMilestoneRuntimeRoutes({
      db: deps.db, platformSecret: deps.env.PLATFORM_SECRET, gates,
      analyticsEnabled: getPostHogConfig(deps.env) !== null,
      // R-REF-2: the referrer's reward follows the friend's activation.
      ...(grant ? { onActivated: (clerkUserId: string) => {
        void settleReferralRewards(deps.db, { refereeId: clerkUserId, at: new Date(), grant, activated: true }).catch((error: unknown) => {
          log(`[growth] referral settle failed: ${error instanceof Error ? error.name : 'unknown'}`);
        });
      } } : {}),
    }));
    const referral = createReferralRoutes({
      db: deps.db, gates, resolveUserId: deps.resolveUserId, emailHmacKey: config.emailHmacKey,
      ...(config.clerkSecretKey ? { emails: createClerkVerifiedEmailReader({ secretKey: config.clerkSecretKey }) } : {}),
      ...(grant ? { grant } : {}),
    });
    app.route('/', referral.routes);
    referralSummary = referral.readSummary;
    app.route('/', createRuntimeStateRoutes({ db: deps.db, platformSecret: deps.env.PLATFORM_SECRET, gates }));
    app.route('/', createCreditStateRoutes({ db: deps.db, platformSecret: deps.env.PLATFORM_SECRET, gates }));
    app.route('/', createRunShareRoutes({
      db: deps.db, platformSecret: deps.env.PLATFORM_SECRET, gates,
      ...(deps.env.SITES_EDGE_SECRET ? { edgeSecret: deps.env.SITES_EDGE_SECRET } : {}),
      ...(deps.env.GROWTH_SHARE_ORIGIN ? { shareOrigin: deps.env.GROWTH_SHARE_ORIGIN } : {}),
      bylineFor: async (clerkUserId) => {
        const user = await deps.db.executor.selectFrom('users').select('display_name')
          .where('clerk_id', '=', clerkUserId).executeTakeFirst();
        // First name only (R-SHR-4 "Ava · with OpenCode on Matrix").
        return user?.display_name.trim().split(/\s+/)[0]?.slice(0, 32) || null;
      },
    }));
    app.route('/internal/ai-funded', createCampaignOperatorRoutes({ db: deps.db, operatorSecret: deps.env.PLATFORM_SECRET, gates }));
  }
  // Only expose the owner rollout after the campaign, its history and the policy commit.
  void seedFigmaFreeAiPolicy(deps.db, new Date(), deps.legacyPromotion).then(() => setFreeAiPolicyGate(gates)).catch((error: unknown) => {
    log(`[growth] campaign seed failed: ${error instanceof Error ? error.name : 'unknown'}`);
  });
  app.route('/', createClaimRoutes({
    db: deps.db, gates, resolveUserId: deps.resolveUserId, sleepAfterMinutes: config.sleepAfterMinutes, maxRuntimes: config.defaultRegionCap,
    ...(telemetry ? { telemetry } : {}),
    ...(deps.env.PLATFORM_SECRET ? { operatorSecret: deps.env.PLATFORM_SECRET } : {}),
    ...(maxProvisionAttempts ? { maxProvisionAttempts } : {}),
  }));
  return referralSummary;
}

function telemetryFor(capture: RegisterGrowthDeps['capture']): GrowthTelemetry | undefined {
  if (!capture) return undefined;
  return { capture: (event, distinctId, properties) => capture(event, properties, { distinctId }) };
}

/**
 * Background passes (spec 2793 §9): hold sweeper (60 s), invite pacer
 * (5 min) and, once a mailer exists (Q14), the outbox sender (30 s). Only on
 * worker-role platforms; the startup owner drains the returned handle.
 */
export function registerGrowthWorkers(input: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  flags?: ServerFeatureFlags;
  enabled: boolean;
  capture?: RegisterGrowthDeps['capture'];
  mailer?: GrowthMailer;
  fundedRepository?: RegisterGrowthDeps['fundedRepository'];
}): RunningWorkers | undefined {
  const gates = createGrowthGates({ env: input.env, ...(input.flags ? { flags: input.flags } : {}) });
  if (!input.enabled) return;
  const loaded = loadGrowthConfig(input.env);
  const maxProvisionAttempts = Number(input.env.CUSTOMER_VPS_MAX_PROVISION_ATTEMPTS) || undefined;
  const telemetry = telemetryFor(input.capture);
  const workers: GrowthWorker[] = [
    // Each release commits under its owner's fence, independently of issuance switches.
    { name: 'hold-sweeper', intervalMs: 60_000, singleFlight: false, run: async (db, at, signal) => {
      await releaseExpiredHolds(db, {
        at, env: input.env, maxProvisionAttempts, signal,
        onReleased: (hold) => telemetry?.capture('matrix_waitlist_hold_expired', hold.clerkUserId, { region: hold.regionId }),
      });
    } },
    { name: 'waitlist-retention', intervalMs: 60 * 60_000, run: pruneWaitlistHistory },
  ];
  const send = createMilestoneAnalyticsSender(input.env);
  if (send) workers.push({ name: 'milestone-analytics', intervalMs: 5_000, singleFlight: false,
    run: (db, _at, signal) => dispatchMilestoneAnalytics(db, { send, signal, env: input.env }),
  });
  if (!gates.umbrellaOn || !loaded.ok) return startGrowthWorkers({ db: input.db, workers });
  workers.push({ name: 'milestone-receipts-prune', intervalMs: 60 * 60_000, run: async (db, at) => { await pruneMilestoneReceipts(db, at); } });
  workers.push(
    // Not single-flight: each invitation takes the owner's deletion lock, then the capacity lock, in its
    // own transaction. A pass-wide transaction would hold the capacity lock while taking the next
    // owner's lock and could deadlock with a free admission. Concurrent passes stay exact because room
    // is re-read under the capacity lock for every hold and entries are taken with SKIP LOCKED.
    { name: 'invite-pacer', intervalMs: 5 * 60_000, singleFlight: false, run: async (db, at, signal) => {
      await paceInvites(db, {
        at, env: input.env, maxProvisionAttempts, maxRuntimes: loaded.config.defaultRegionCap, signal,
        isOwnerEligible: (ownerId) => gates.enabled('waitlist', ownerId),
        onInvited: (ownerId, regionId) => telemetry?.capture('matrix_waitlist_invited', ownerId, { region: regionId, source: 'pacer' }),
      });
    } },
  );
  const referralGrant = input.fundedRepository?.grantCreditInTransaction;
  if (referralGrant) {
    workers.push({ name: 'referral-settle', intervalMs: 5 * 60_000, singleFlight: false, run: async (db, at) => {
      if (await gates.enabled('referrals', 'matrix-platform')) await settlePendingReferrals(db, { at, grant: referralGrant });
    } });
  }
  const appOrigin = input.env.MATRIX_APP_ORIGIN ?? 'https://app.matrix-os.com';
  if (input.mailer && loaded.config.clerkSecretKey) {
    const emails = createClerkVerifiedEmailReader({ secretKey: loaded.config.clerkSecretKey });
    const { claimTokenKey } = loaded.config;
    const mailer = input.mailer;
    workers.push({ name: 'outbox-sender', intervalMs: 30_000, singleFlight: false, run: async (db) => {
      if (await gates.enabled('waitlist', 'matrix-platform')) {
        await sendDueInvites({ db, mailer, emails, claimTokenKey, claimUrl: (token) => `${appOrigin}/claim/${token}` });
      }
    } });
  }
  return startGrowthWorkers({ db: input.db, workers });
}
