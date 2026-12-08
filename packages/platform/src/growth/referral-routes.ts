import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ReferralAttachRequestSchema } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { createBoundedRateLimiter } from '../request-admission.js';
import type { CampaignLedgerGrant } from './campaign-claim.js';
import { getCampaign } from './campaign-repository.js';
import { REFERRAL_CAMPAIGN_ID } from './campaign-seed.js';
import type { VerifiedEmailReader } from './clerk-email.js';
import { emailHmac } from './config.js';
import type { GrowthGates } from './flags.js';
import { attachReferral, referralSummary, settleReferralRewards } from './referrals.js';
import { growthError } from './waitlist-routes.js';

/**
 * Referral routes (spec 2793 §8, R-REF-1..4; Figma 81.13). Owner session,
 * 1 KiB attach body, 10 a minute. The friend attaches the `ref` from their
 * first touch after sign-up; rewards settle as soon as their conditions hold.
 */
export interface ReferralRouteDeps {
  db: PlatformDB;
  gates: GrowthGates;
  resolveUserId: (c: Context) => Promise<string | null>;
  emails?: VerifiedEmailReader;
  emailHmacKey: Buffer;
  grant?: CampaignLedgerGrant;
  linkOrigin?: string;
  now?: () => Date;
}

export function createReferralRoutes(deps: ReferralRouteDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  const limiter = createBoundedRateLimiter(10);

  async function owner(c: Context): Promise<string | Response> {
    const userId = await deps.resolveUserId(c);
    if (!userId) return growthError(c, 401, 'unauthorized');
    if (!await deps.gates.enabled('referrals', userId)) return growthError(c, 503, 'unavailable');
    if (!limiter.check(userId)) return growthError(c, 429, 'rate_limited');
    return userId;
  }

  async function hmacFor(clerkUserId: string): Promise<string | null> {
    if (!deps.emails) return null;
    const email = await deps.emails.read(clerkUserId);
    return email ? emailHmac(deps.emailHmacKey, email) : null;
  }

  async function signedUpAt(clerkUserId: string): Promise<Date> {
    const user = await deps.db.executor.selectFrom('users').select('created_at')
      .where('clerk_id', '=', clerkUserId).executeTakeFirst();
    return user ? new Date(user.created_at as unknown as string) : now();
  }

  app.get('/api/growth/referral', async (c) => {
    const userId = await owner(c);
    if (userId instanceof Response) return userId;
    try {
      const campaign = await getCampaign(deps.db, REFERRAL_CAMPAIGN_ID);
      const amount = campaign?.state === 'active' ? campaign.amountMicrousd : 0;
      return c.json(await referralSummary(deps.db, {
        clerkUserId: userId, linkOrigin: deps.linkOrigin ?? 'https://matrix-os.com', amounts: { friend: amount, referrer: amount },
      }));
    } catch (error: unknown) {
      console.error('[growth] referral summary failed', error instanceof Error ? error.name : 'unknown');
      return growthError(c, 503, 'unavailable');
    }
  });

  app.post('/api/growth/referral/attach', bodyLimit({ maxSize: 1024, onError: (c) => growthError(c, 400, 'invalid_request') }), async (c) => {
    const userId = await owner(c);
    if (userId instanceof Response) return userId;
    let raw: unknown;
    try { raw = await c.req.json(); } catch (error: unknown) {
      void error;
      return growthError(c, 400, 'invalid_request');
    }
    const parsed = ReferralAttachRequestSchema.safeParse(raw);
    if (!parsed.success) return growthError(c, 400, 'invalid_request');
    try {
      const at = now();
      const result = await attachReferral(deps.db, {
        refereeId: userId, code: parsed.data.code, refereeEmailHmac: await hmacFor(userId),
        signedUpAt: await signedUpAt(userId), at, emailHmacFor: hmacFor,
      });
      if (result.state === 'attached' && deps.grant) {
        await settleReferralRewards(deps.db, { refereeId: userId, at, grant: deps.grant, activated: false });
      }
      return c.json(result);
    } catch (error: unknown) {
      console.error('[growth] referral attach failed', error instanceof Error ? error.name : 'unknown');
      return growthError(c, 503, 'unavailable');
    }
  });

  return app;
}

/** Pending rewards whose conditions may now hold (computer ready, friend activated): bounded pass for the worker. */
export async function settlePendingReferrals(db: PlatformDB, input: { at: Date; grant: CampaignLedgerGrant; limit?: number }): Promise<number> {
  const pending = await db.executor.selectFrom('growth_referrals').select(['referee_clerk_user_id'])
    .where((eb) => eb.or([eb('friend_reward_state', '=', 'pending'), eb('referrer_reward_state', '=', 'pending')]))
    .orderBy('signed_up_at').limit(input.limit ?? 100).execute();
  let settled = 0;
  for (const row of pending) {
    const activated = await db.executor.selectFrom('growth_owner_milestones').select('milestone')
      .where('clerk_user_id', '=', row.referee_clerk_user_id).where('milestone', '=', 'activated').executeTakeFirst();
    const result = await settleReferralRewards(db, { refereeId: row.referee_clerk_user_id, at: input.at, grant: input.grant, activated: Boolean(activated) });
    if (result.friend !== 'waiting' || result.referrer !== 'waiting') settled += 1;
  }
  return settled;
}
