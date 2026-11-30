import type {
  MatrixHostedBillingPlanSlug,
  MatrixMachineProfile,
} from './billing-catalog.js';

/** Safe to return to every shell, including the native mobile app. */
export type UpgradeStatus =
  | { status: 'idle' }
  | { status: 'awaiting_payment' | 'confirming_payment' | 'moving'; planSlug: MatrixHostedBillingPlanSlug };

export interface FreeUpgradeQuote {
  upgradeId: string;
  expiresAt: string;
  quote: MatrixMachineProfile & { monthlyUsd: number };
}
