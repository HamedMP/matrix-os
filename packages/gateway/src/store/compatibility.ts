import type { StoreIncompatibility } from "@matrix-os/contracts/store";

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/**
 * R-ER-4, one rule for installs, updates and listing detail: a release with a minimum Matrix
 * version needs this computer to run at least that. Null when it can run here. A computer whose
 * version is not known ("unknown", a development build) is not held back.
 */
export function storeIncompatibility(computer: { version: string }, minMatrixVersion: string | null | undefined): StoreIncompatibility | null {
  if (!minMatrixVersion || computer.version === "unknown" || compareVersions(computer.version, minMatrixVersion) >= 0) return null;
  return { minVersion: minMatrixVersion, currentVersion: computer.version };
}
