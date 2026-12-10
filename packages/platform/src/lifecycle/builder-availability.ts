import { MATRIX_HOSTED_BILLING_REGIONS } from '@matrix-os/contracts';
import type { BuilderAvailability } from '@matrix-os/contracts/lifecycle';
import { DEFAULT_BILLING_PLAN_DEFINITIONS, loadRuntimeCatalog, resolveServerType, type MatrixBillingPlanSlug } from '../billing.js';
import { METAL_SERVER_TYPE } from '../substrates/metal-paid-builder.js';

/**
 * Whether a Builder bought now can be built now (spec 2792 LC-3, Hamed
 * 2026-12-08). In the Studio v2 catalog Builder is a VM on Matrix bare metal
 * and never runs on Hetzner, so with no room it is a waitlist in every region.
 * Any other catalog sells Builder on Hetzner, which is always `available`.
 */

/** Reads metal capacity for one Builder; read-only (PaidBuilder.availability). */
export type BuilderAvailabilityReader = () => Promise<BuilderAvailability>;

/** Whether the catalog this deployment sells runs the plan on Matrix bare metal. */
export function planRunsOnMetal(env: NodeJS.ProcessEnv, planSlug: MatrixBillingPlanSlug): boolean {
  const plan = DEFAULT_BILLING_PLAN_DEFINITIONS.find((candidate) => candidate.slug === planSlug);
  if (!plan) return false;
  const catalog = loadRuntimeCatalog(env);
  return MATRIX_HOSTED_BILLING_REGIONS.some((region) =>
    resolveServerType(catalog, plan.defaultCatalogSku, region.slug) === METAL_SERVER_TYPE);
}

/**
 * Fails closed: without a metal runtime, or when the read fails, a metal
 * Builder is a waitlist, so nobody pays for one that cannot be built.
 */
export async function resolveBuilderAvailability(input: {
  env: NodeJS.ProcessEnv;
  read?: BuilderAvailabilityReader;
  logError?: (message: string, error: unknown) => void;
}): Promise<BuilderAvailability> {
  if (!planRunsOnMetal(input.env, 'matrix_builder')) return 'available';
  if (!input.read) return 'waitlist';
  try {
    return await input.read();
  } catch (error: unknown) {
    (input.logError ?? ((message, cause) => console.error(message, cause instanceof Error ? cause.name : typeof cause)))(
      '[platform] builder availability failed', error,
    );
    return 'waitlist';
  }
}
