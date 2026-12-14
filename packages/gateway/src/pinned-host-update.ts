import { randomUUID } from "node:crypto";
import { link, lstat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { z } from "zod/v4";
import {
  PINNED_HOST_UPDATE_WINDOW_MS, VERIFY_HOST_ROLLBACK_PATH, VerifyHostRollbackSchema,
  type PinnedHostUpdateDispatchSchema, type PinnedHostUpdateSchema,
} from "@matrix-os/contracts/pinned-host-update";

const STAGING_DIR = "/opt/matrix/staging";
const REQUEST_FILE = "pinned-update.json";
const CAPABILITY_FILE = "pinned-update-capable";

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

export async function verifyPinnedHostRollback(
  pin: z.infer<typeof PinnedHostUpdateSchema>, rollbackProof: string | undefined,
): Promise<boolean> {
  const request = VerifyHostRollbackSchema.safeParse({
    ...pin, rollbackProof, machineId: process.env.MATRIX_MACHINE_ID, handle: process.env.MATRIX_HANDLE,
  });
  const remaining = pin.expiresAt - Date.now();
  const platform = URL.parse(process.env.PLATFORM_INTERNAL_URL ?? "");
  const token = process.env.UPGRADE_TOKEN;
  if (!request.success || remaining <= 0 || remaining > PINNED_HOST_UPDATE_WINDOW_MS
    || !token || platform?.protocol !== "https:" || platform.username || platform.password) return false;
  const response = await fetch(new URL(VERIFY_HOST_ROLLBACK_PATH, platform.origin).href, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(request.data),
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  await response.body?.cancel();
  return response.status === 204;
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
export async function enqueuePinnedHostUpdate(request: z.infer<typeof PinnedHostUpdateDispatchSchema>, dir = STAGING_DIR): Promise<"accepted" | "busy" | "unavailable"> {
  const supported = await readManagedHostUpdateState(dir);
  if (supported === undefined) return "unavailable";
  if (supported === "busy") return "busy";

  const temp = join(dir, `pinned-update-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, JSON.stringify(request), { flag: "wx", mode: 0o600 });
    const remaining = request.expiresAt - Date.now();
    if (remaining <= 0 || remaining > PINNED_HOST_UPDATE_WINDOW_MS) return "unavailable";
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
