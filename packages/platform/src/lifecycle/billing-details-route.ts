import { Hono, type Context } from 'hono';
import { z } from 'zod/v4';
import {
  BILLING_INVOICES_PER_PAGE,
  BillingDetailsSchema,
  type BillingDetails,
} from '@matrix-os/contracts/lifecycle';
import type { StripeBillingClient, StripeBillingDetailsProjection } from '../billing/stripe-client.js';
import type { PlatformDB } from '../db.js';
import { getBillingCustomerByClerkUserId } from '../db.js';
import { LIFECYCLE_UNAVAILABLE, lifecycleSwitchOpen } from './feature-gate.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';

/**
 * `GET /billing/details` (spec 2792 LC-9): default card and invoices, 12 a
 * page. Owner from the session only. Stripe text and errors never reach the
 * client; an owner with no Stripe customer gets an empty, honest answer.
 */
const QuerySchema = z.strictObject({ cursor: z.string().max(64).regex(/^in_[A-Za-z0-9]+$/).optional() });
const STRIPE_DEADLINE_MS = 10_000;

const PLAN_WORDS: ReadonlyArray<[RegExp, string]> = [
  [/\bmax\b/i, 'Max'], [/\bbuilder\b/i, 'Builder'], [/\bstarter\b/i, 'Starter'], [/\bcredit\b/i, 'AI credit'],
];

/** A short, known label for an invoice line; anything else becomes "Matrix". */
export function invoiceLabel(text: string | null): string {
  if (!text) return 'Matrix';
  return PLAN_WORDS.find(([pattern]) => pattern.test(text))?.[1] ?? 'Matrix';
}

const INVOICE_STATUSES = new Set(['paid', 'open', 'void', 'uncollectible', 'draft']);

export function toBillingDetails(projection: StripeBillingDetailsProjection, renewsAt: string | null = null): BillingDetails {
  const invoices = projection.invoices.slice(0, BILLING_INVOICES_PER_PAGE);
  return BillingDetailsSchema.parse({
    renewsAt,
    paymentMethod: projection.paymentMethod,
    invoices: invoices.map((invoice) => ({
      id: invoice.id,
      createdAt: new Date(invoice.created * 1000).toISOString(),
      amountMinor: invoice.status === 'paid' ? invoice.amountPaid : invoice.amountDue,
      currency: invoice.currency.toLowerCase(),
      status: invoice.status && INVOICE_STATUSES.has(invoice.status) ? invoice.status : 'open',
      description: invoiceLabel(invoice.firstLineDescription ?? invoice.description),
      pdfUrl: invoice.pdfUrl?.startsWith('https://') ? invoice.pdfUrl : null,
    })),
    nextCursor: projection.hasMore && invoices.length ? invoices[invoices.length - 1]!.id : null,
  });
}

export function createBillingDetailsRoutes(deps: {
  db: PlatformDB;
  stripe: StripeBillingClient;
  env: NodeJS.ProcessEnv;
  flags?: ServerFeatureFlags;
  resolveClerkUserId(c: Context): Promise<string | null>;
}): Hono {
  const app = new Hono();
  app.get('/details', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const owner = await deps.resolveClerkUserId(c);
    if (!await lifecycleSwitchOpen(deps, owner)) return c.json(LIFECYCLE_UNAVAILABLE, 503);
    if (!owner) return c.json({ error: 'Unauthorized' }, 401);
    const entries = Object.entries(c.req.queries());
    const query = QuerySchema.safeParse(Object.fromEntries(entries.map(([key, values]) => [key, values[0]])));
    if (!query.success || entries.some(([, values]) => values.length !== 1)) return c.json({ error: 'invalid_request' }, 400);
    try {
      const customer = await getBillingCustomerByClerkUserId(deps.db, owner);
      const subscription = await deps.db.executor.selectFrom('billing_subscriptions').select(['current_period_end', 'status'])
        .where('clerk_user_id', '=', owner).where('runtime_slot', '=', 'primary')
        .where('status', 'in', ['active', 'trialing', 'past_due']).orderBy('updated_at', 'desc').executeTakeFirst();
      const periodEnd = subscription?.current_period_end ? Date.parse(String(subscription.current_period_end)) : Number.NaN;
      const renewsAt = Number.isFinite(periodEnd) ? new Date(periodEnd).toISOString() : null;
      if (!customer || !deps.stripe.listBillingDetails) {
        return c.json(BillingDetailsSchema.parse({ renewsAt: null, paymentMethod: null, invoices: [], nextCursor: null }));
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const projection = await Promise.race([
          deps.stripe.listBillingDetails({
            customerId: customer.stripeCustomerId, limit: BILLING_INVOICES_PER_PAGE,
            ...(query.data.cursor ? { startingAfter: query.data.cursor } : {}),
          }),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('stripe_deadline')), STRIPE_DEADLINE_MS); }),
        ]);
        return c.json(toBillingDetails(projection, renewsAt));
      } finally {
        clearTimeout(timer);
      }
    } catch (error: unknown) {
      console.error('[billing] details unavailable:', error instanceof Error ? error.name : typeof error);
      return c.json(LIFECYCLE_UNAVAILABLE, 503);
    }
  });
  return app;
}
