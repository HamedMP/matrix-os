import { lstat, writeFile } from "node:fs/promises";

// Host-local state, outside the mirrored home and owned by the runtime user.
export const PAID_HOME_RESTORE_MARKER = "/var/lib/matrix/db/paid-home-restored";

export async function beginPaidHomeRestore(marker: string | undefined): Promise<(() => Promise<void>) | undefined> {
  if (!marker) return undefined;
  try {
    const existing = await lstat(marker);
    if (!existing.isFile()) throw new Error("invalid paid home restore marker");
    return undefined;
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  return () => writeFile(marker, "", { flag: "wx", mode: 0o600 });
}
