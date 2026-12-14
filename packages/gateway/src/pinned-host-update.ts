import { randomUUID } from "node:crypto";
import { link, lstat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { z } from "zod/v4";
import type { PinnedHostUpdateSchema } from "@matrix-os/contracts/pinned-host-update";

const MAX_REQUEST_WINDOW_MS = 60_000;
const STAGING_DIR = "/opt/matrix/staging";
const REQUEST_FILE = "pinned-update.json";
const CAPABILITY_FILE = "pinned-update-capable";

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

export async function readManagedHostUpdateState(dir = STAGING_DIR): Promise<"idle" | "busy" | undefined> {
  try {
    await lstat(join(dir, REQUEST_FILE));
    return "busy";
  } catch (error: unknown) {
    if (!hasCode(error, "ENOENT")) throw error;
  }
  try {
    const capability = await lstat(join(dir, CAPABILITY_FILE));
    return capability.isFile() ? "idle" : undefined;
  } catch (error: unknown) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

/** Publish a complete request atomically. The sync agent keeps it visible until the apply settles. */
export async function enqueuePinnedHostUpdate(request: z.infer<typeof PinnedHostUpdateSchema>, dir = STAGING_DIR): Promise<"accepted" | "busy" | "unavailable"> {
  const supported = await readManagedHostUpdateState(dir);
  if (supported === undefined) return "unavailable";
  if (supported === "busy") return "busy";

  const temp = join(dir, `pinned-update-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, JSON.stringify(request), { flag: "wx", mode: 0o600 });
    const remaining = request.expiresAt - Date.now();
    if (remaining <= 0 || remaining > MAX_REQUEST_WINDOW_MS) return "unavailable";
    await link(temp, join(dir, REQUEST_FILE));
    return "accepted";
  } catch (error: unknown) {
    if (hasCode(error, "EEXIST")) return "busy";
    throw error;
  } finally {
    await unlink(temp).catch((error: unknown) => {
      if (!hasCode(error, "ENOENT")) console.warn("[system-update] Failed to remove a pinned update temp file", error);
    });
  }
}
