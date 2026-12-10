import { MATRIX_HOSTED_BILLING_REGIONS, type MatrixHostedBillingRegionSlug } from '@matrix-os/contracts';

export function resolveRuntimePlacement(
  machineLocation: string | null | undefined,
  fallbackRegionSlug: MatrixHostedBillingRegionSlug | null = null,
) {
  return MATRIX_HOSTED_BILLING_REGIONS.find((region) => region.location === machineLocation)
    ?? MATRIX_HOSTED_BILLING_REGIONS.find((region) => region.slug === fallbackRegionSlug)
    ?? null;
}
