import { withProfileRefreshLock } from "../mcp/remote-oauth-lock.js";
import { readFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { z } from "zod/v4";
import { writeUtf8FileAtomic } from "../lib/atomic-write.js";
import { profileAuthPath } from "../lib/profiles.js";

export const AuthDataSchema = z.object({
  sessionId: z.uuid().optional(),
  idleExpiresAt: z.number().optional(),
  maxExpiresAt: z.number().optional(),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).optional(),
  expiresAt: z.number().nonnegative(),
  userId: z.string().min(1),
  handle: z.string().min(1),
  runtimeSlot: z.string().min(1).max(32).optional(),
});

export type AuthData = z.infer<typeof AuthDataSchema>;

export class ProfileIdentityChanged extends Error {
  constructor() {
    super("Profile identity changed. Restart the connection.");
  }
}

/** A bearer rotation may continue a connection. A new device approval may not. */
export function sameAuthSession(a: AuthData, b: AuthData): boolean {
  return a.userId === b.userId && a.runtimeSlot === b.runtimeSlot && a.handle === b.handle &&
    a.sessionId === b.sessionId;
}

function authFilePath(): string {
  return join(homedir(), ".matrixos", "auth.json");
}

export function authFilePathForProfile(
  profileName: string,
  configDir?: string,
): string {
  return profileAuthPath(profileName, configDir);
}

export async function loadAuth(path?: string): Promise<AuthData | null> {
  const filePath = path ?? authFilePath();
  try {
    const raw = await readFile(filePath, "utf-8");
    const parsed: unknown = JSON.parse(raw);
    return AuthDataSchema.parse(parsed);
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      "code" in err &&
      (err as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return null;
    }
    throw err;
  }
}

export async function saveAuth(
  data: AuthData,
  path?: string,
  key?: { privateKey: string; origin: string },
): Promise<void> {
  const filePath = path ?? authFilePath();
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  await withProfileRefreshLock(filePath + ".lock", () => writeGrant(data, filePath, key));
}

export async function writeGrant(data: AuthData, path: string, key?: { privateKey: string; origin: string }) {
  await writeUtf8FileAtomic(path, JSON.stringify({ ...data, ...key }, null, 2), 0o600);
}

export async function clearAuth(path?: string): Promise<void> {
  const filePath = path ?? authFilePath();
  try {
    const { unlink } = await import("node:fs/promises");
    await unlink(filePath);
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      "code" in err &&
      (err as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return;
    }
    throw err;
  }
}

export async function loadProfileAuth(
  profileName: string,
  configDir?: string,
  expected?: AuthData,
): Promise<AuthData | null> {
  const path = authFilePathForProfile(profileName, configDir);
  const auth = await loadAuth(path);
  if (expected && auth && !sameAuthSession(expected, auth)) {
    throw new ProfileIdentityChanged();
  }
  if (!auth?.sessionId) return auth;
  const { getFreshAuth } = await import("./device-session.js");
  return getFreshAuth(path, profileName, configDir, auth);
}

export function saveProfileAuth(
  profileName: string,
  data: AuthData,
  configDir?: string,
): Promise<void> {
  return saveAuth(data, authFilePathForProfile(profileName, configDir));
}

export async function clearProfileAuth(
  profileName: string,
  configDir?: string,
): Promise<void> {
  const path = authFilePathForProfile(profileName, configDir);
  const auth = await loadAuth(path);
  if (auth?.sessionId) {
    const { logoutSession } = await import("./device-session.js");
    return logoutSession(path, auth.sessionId);
  }
  return clearAuth(path);
}

export function isExpired(auth: AuthData): boolean {
  return Date.now() >= auth.expiresAt;
}
