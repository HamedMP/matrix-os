import { z } from "zod/v4";

export const HostBundleDigestSchema = z.string().regex(/^[a-f0-9]{64}$/).refine((digest) => digest !== "0".repeat(64));
export const HostBundleVersionSchema = z.string().max(128).regex(/^(?:v[0-9]|main-[A-Za-z0-9])[A-Za-z0-9._-]*$/);

export const PinnedHostUpdateSchema = z.strictObject({
  version: HostBundleVersionSchema,
  expectedSha256: HostBundleDigestSchema,
  allowRollback: z.boolean(),
  expiresAt: z.number().int().positive(),
});

export const ManagedHostUpdateStateSchema = z.enum(["idle", "busy"]);

/** Only date-based host bundle releases have a known ordering. */
export function compareManagedHostVersions(candidate: string, current: string): number | undefined {
  if (candidate === current) return 0;
  const parse = (version: string) => /^v?(\d{4})\.(\d{2})\.(\d{2})[-.](\d{1,12})$/.exec(version);
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return undefined;
  for (let i = 1; i <= 4; i++) {
    const difference = Number(a[i] ?? 0) - Number(b[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}
