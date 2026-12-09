import { Hono } from 'hono';
import { sql } from 'kysely';
import type { CreditState, FreeAiPolicy } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import type { GrowthGates } from './flags.js';
import { getFreeAiPolicy, getLiveFreeAiPolicy, nextUtcMidnight, readOwnerPromotionalSpendToday } from './free-ai-policy.js';
import { authenticateRuntime } from './milestone-runtime-routes.js';
import { growthError } from './waitlist-routes.js';

/**
 * Owner credit state for 81.8 (spec 2793 R-CR-5, R-CR-6), read from the
 * funded ledger and balances in one snapshot. The daily cap is reported only
 * for free owners without add-on credit, mirroring admission.
 */
export async function readCreditState(
  db: PlatformDB,
  input: { ownerId: string; free: boolean; at: Date },
  livePolicy?: Pick<FreeAiPolicy, 'dailyOwnerCapMicrousd'>,
): Promise<CreditState> {
  const balances = await db.executor.selectFrom('ai_funded_runtime_balances')
    .select([
      sql<string>`COALESCE(SUM(promotional_balance_microusd), 0)`.as('promotional'),
      sql<string>`COALESCE(SUM(addon_balance_microusd), 0)`.as('addon'),
    ])
    .where('owner_id', '=', input.ownerId).executeTakeFirstOrThrow();
  const ledger = await db.executor.selectFrom('ai_funded_credit_ledger')
    .select([
      sql<string>`COALESCE(SUM(amount_microusd) FILTER (WHERE kind = 'promotional_grant'), 0)`.as('promotional_granted'),
      sql<string>`COUNT(*) FILTER (WHERE kind = 'addon_grant' AND expires_at IS NOT NULL)`.as('expiring_addons'),
      sql<string>`COUNT(*) FILTER (WHERE kind = 'addon_grant')`.as('addons'),
    ])
    .where('owner_id', '=', input.ownerId).executeTakeFirstOrThrow();
  const addon = Number(balances.addon);
  const policy = livePolicy ?? await getLiveFreeAiPolicy(db.executor, input.ownerId);
  const capped = input.free && addon === 0 ? policy.dailyOwnerCapMicrousd : null;
  return {
    promotionalRemainingMicrousd: Number(balances.promotional),
    promotionalGrantedMicrousd: Number(ledger.promotional_granted),
    addonRemainingMicrousd: addon,
    addonNeverExpires: Number(ledger.addons) > 0 && Number(ledger.expiring_addons) === 0,
    dailyCapMicrousd: capped,
    spentTodayMicrousd: capped === null ? 0 : await readOwnerPromotionalSpendToday(db.executor, input.ownerId, input.at),
    resetAt: nextUtcMidnight(input.at).at,
    computedAt: input.at.toISOString(),
  };
}

export function createCreditStateRoutes(deps: { db: PlatformDB; platformSecret: string; gates: GrowthGates; now?: () => Date }): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  app.get('/internal/growth/runtimes/:handle/credit', async (c) => {
    try {
      const machine = await authenticateRuntime(c, deps.db, deps.platformSecret);
      if (!machine) return growthError(c, 401, 'unauthorized');
      if (!await deps.gates.enabled('starterCampaigns', machine.clerkUserId)) return growthError(c, 503, 'unavailable');
      const [entitlement, policy] = await Promise.all([
        deps.db.executor.selectFrom('billing_entitlements').select('source')
          .where('clerk_user_id', '=', machine.clerkUserId).executeTakeFirst(),
        getFreeAiPolicy(deps.db.executor),
      ]);
      return c.json(await readCreditState(deps.db, { ownerId: machine.clerkUserId, free: entitlement?.source === 'free', at: now() }, policy));
    } catch (error: unknown) {
      console.error('[growth] credit state failed', error instanceof Error ? error.name : 'unknown');
      return growthError(c, 503, 'unavailable');
    }
  });
  return app;
}
