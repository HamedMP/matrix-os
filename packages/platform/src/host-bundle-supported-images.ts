import { z } from 'zod/v4';

/** Clean Hetzner base images a host bundle can declare support for. */
export const CUSTOMER_VPS_BASE_IMAGES = ['ubuntu-24.04', 'ubuntu-26.04'] as const;

/**
 * Releases registered without a declaration predate Ubuntu 26.04 support: they
 * install Ubuntu's own PostgreSQL client, which on 26.04 is version 18 and
 * cannot restore backups into the VPS's PostgreSQL 16 server.
 */
export const LEGACY_HOST_BUNDLE_SUPPORTED_IMAGES: readonly string[] = ['ubuntu-24.04'];

export const HostBundleSupportedImagesSchema = z.array(z.enum(CUSTOMER_VPS_BASE_IMAGES))
  .min(1)
  .max(CUSTOMER_VPS_BASE_IMAGES.length * 2)
  .transform((images) => canonicalSupportedImages(images));

export function canonicalSupportedImages(images: readonly string[]): string[] {
  return [...new Set(images)].sort();
}

export function hostBundleSupportsImage(
  release: { supportedImages: readonly string[] } | null | undefined,
  image: string,
): boolean {
  return (release?.supportedImages ?? LEGACY_HOST_BUNDLE_SUPPORTED_IMAGES).includes(image);
}
