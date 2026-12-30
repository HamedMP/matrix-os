export const LEGACY_DISCOVERY_HOST_KEY_PATH = "data/discovery/.host-key";

/** Covers the old key and its dot-suffixed temp and recovery files. */
export function isLegacyDiscoveryHostKeyPath(path: string): boolean {
  const key = LEGACY_DISCOVERY_HOST_KEY_PATH;
  return path === key || path.startsWith(`${key}.`) || path.startsWith(`${key}/`);
}
