import { lstat, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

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

/** Reconcile boot defaults on the unrouted host after checking the backup bytes. */
export async function makePaidHomePathWritable(resolvedHome: string, safeRelativePath: string): Promise<void> {
  const parts = safeRelativePath.split("/");
  let path = resolvedHome;
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!entry) return;
    const leaf = index === parts.length - 1;
    if (leaf && entry.isDirectory()) {
      await rm(path, { recursive: true });
      return;
    }
    if (!leaf && entry.isFile()) {
      await unlink(path);
      return;
    }
    if (leaf ? !entry.isFile() : !entry.isDirectory()) throw new Error("unsafe paid home restore path");
  }
}
