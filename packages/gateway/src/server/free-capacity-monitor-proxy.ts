import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";

/**
 * The operator's free capacity monitor (ENG-735) reads the platform's
 * read-only capacity summary through the app proxy (`MatrixOS.proxyFetch`).
 * Apps cannot send headers, so the gateway attaches the summary's read token
 * here, from an owner config file that only an operator creates. The token
 * goes only to this one exact URL and never back to the app; without the
 * file the URL is refused like any other host outside the proxy allowlist.
 * The token reads counts only: it is not the platform operator secret.
 */

export const FREE_CAPACITY_MONITOR_URL = "https://app.matrix-os.com/internal/free-capacity";
export const FREE_CAPACITY_MONITOR_CONFIG_PATH = "system/free-capacity-monitor.json";
const MAX_CONFIG_BYTES = 4096;

const MonitorConfigSchema = z.strictObject({
  // The platform's token format: 32-512 printable ASCII, no whitespace.
  token: z.string().regex(/^[\x21-\x7e]{32,512}$/),
});

/** `Authorization` for the exact summary URL when the owner configured the monitor; otherwise null. */
export async function capacityMonitorAuthorization(homePath: string, target: URL): Promise<string | null> {
  if (target.toString() !== FREE_CAPACITY_MONITOR_URL) return null;
  const path = join(homePath, FREE_CAPACITY_MONITOR_CONFIG_PATH);
  try {
    // lstat: a symlink could point the gateway at a file the owner did not mean to share.
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size > MAX_CONFIG_BYTES) {
      console.warn("[bridge/proxy] capacity monitor config ignored: not a small regular file");
      return null;
    }
    const parsed = MonitorConfigSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    if (!parsed.success) {
      console.warn("[bridge/proxy] capacity monitor config ignored: invalid");
      return null;
    }
    return `Bearer ${parsed.data.token}`;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return null;
    if (err instanceof SyntaxError) {
      console.warn("[bridge/proxy] capacity monitor config ignored: invalid JSON");
      return null;
    }
    console.error("[bridge/proxy] capacity monitor config unreadable:", err instanceof Error ? err.name : "unknown");
    return null;
  }
}
