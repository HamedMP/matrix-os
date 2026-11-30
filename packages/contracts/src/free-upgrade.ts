import { z } from 'zod/v4';
import { MATRIX_HOSTED_BILLING_PLANS, MATRIX_HOSTED_BILLING_PLAN_SLUGS, MATRIX_HOSTED_BILLING_REGION_SLUGS } from './billing-catalog.js';
import type {
  MatrixMachineProfile,
} from './billing-catalog.js';

/** Safe to return to every shell, including the native mobile app. */
export const UpgradeStatusSchema = z.union([
  z.strictObject({ status: z.literal('idle') }),
  z.strictObject({
    status: z.enum(['awaiting_payment', 'confirming_payment', 'moving', 'complete', 'failed']),
    planSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
  }),
]);
export type UpgradeStatus = z.infer<typeof UpgradeStatusSchema>;

export const FreeUpgradeQuoteSchema = z.strictObject({
  upgradeId: z.uuid(),
  expiresAt: z.iso.datetime(),
  quote: z.strictObject({
    planSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
    regionSlug: z.enum(MATRIX_HOSTED_BILLING_REGION_SLUGS),
    serverType: z.enum(['cpx21', 'cpx22', 'cpx31', 'cpx41', 'cpx42', 'cpx52']),
    architecture: z.enum(['x86', 'arm']),
    vcpus: z.number().int().positive(),
    memoryGb: z.number().int().positive(),
    diskGb: z.number().int().positive(),
    monthlyUsd: z.number().positive(),
  }),
});

export function describeFreeUpgrade(status: UpgradeStatus | undefined): string | null {
  switch (status?.status) {
    case 'confirming_payment': return 'Preparing your move';
    case 'moving': return 'Moving your computer';
    case 'complete': return `Upgraded to ${MATRIX_HOSTED_BILLING_PLANS.find(plan => plan.slug === status.planSlug)?.label ?? 'your new plan'}`;
    case 'failed': return 'The move failed. Your Free computer is available.';
    default: return null;
  }
}

export interface FreeUpgradeQuote {
  upgradeId: string;
  expiresAt: string;
  quote: MatrixMachineProfile & { monthlyUsd: number };
}
