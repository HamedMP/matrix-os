import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod/v4";
import { loadProfiles } from "../lib/profiles.js";
import { withProfileRefreshLock } from "../mcp/remote-oauth-lock.js";
import { AuthDataSchema, clearAuth, isExpired, writeGrant, type AuthData } from "./token-store.js";

const localKey = z.object({ privateKey: z.string().min(1), origin: z.string().url() });
type Key = z.infer<typeof localKey>;
type Device = AuthData & { sessionId: string };
const pending = new Map<string, Promise<AuthData | null>>();
const retry = new Map<string, { at: number; delay: number }>();

export function sessionOrigin(value: string) {
  const url = new URL(value);
  if (url.username || url.password || !(url.protocol === "https:" ||
    (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Error("Invalid session origin");
  }
  return url.origin;
}

async function exchange(auth: Device, key: Key, deadline: AbortSignal): Promise<AuthData | null> {
  const { origin, privateKey } = key;
  const post = (action: string, body: object) => fetch(origin + "/api/auth/session/" + action, {
    method: "POST", redirect: "error", signal: deadline,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const sessionId = auth.sessionId;
  const runtimeSlot = auth.runtimeSlot ?? "primary";
  const signingKey = createPrivateKey({ format: "der", type: "pkcs8", key: Buffer.from(privateKey, "base64url") });
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await post("challenge", { sessionId });
    if (!response.ok) break;
    const { nonce } = z.object({ nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).parse(await response.json());
    const message = JSON.stringify(["matrix-session-renew-v1", origin, sessionId, nonce, runtimeSlot]);
    const signature = sign(null, Buffer.from(message), signingKey).toString("base64url");
    const result = await post("renew", { sessionId, nonce, runtimeSlot, signature });
    const body = await result.json();
    if (result.status === 401 && body?.error === "session_ended") return null;
    if (result.status === 400 && body?.error === "challenge_expired") continue;
    if (!result.ok) break;
    const next = AuthDataSchema.parse(body);
    if (next.userId !== auth.userId || next.sessionId !== sessionId || next.runtimeSlot !== runtimeSlot ||
        next.handle !== auth.handle || isExpired(next)) break;
    return next;
  }
  throw unavailable();
}

function unavailable() {
  return Object.assign(new Error("Unable to renew session. Retry when connected."), { code: "platform_unreachable" });
}

async function stored(path: string) {
  try {
    const raw = JSON.parse(await readFile(path, "utf8"));
    return { auth: AuthDataSchema.parse(raw), key: localKey.parse(raw) };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw unavailable();
  }
}

async function refresh(path: string, auth: Device, key: Key): Promise<AuthData | null> {
  const backoff = retry.get(auth.sessionId);
  if (backoff && backoff.at > Date.now()) {
    if (isExpired(auth)) throw unavailable();
    return auth;
  }
  let next: AuthData | null;
  try {
    next = await exchange(auth, key, AbortSignal.timeout(9000));
    retry.delete(auth.sessionId);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const delay = Math.min(60_000, backoff ? backoff.delay * 2 : 5000);
    if (retry.size >= 64) retry.delete(retry.keys().next().value!);
    retry.set(auth.sessionId, { at: Date.now() + delay, delay });
    if (isExpired(auth)) throw unavailable();
    return auth;
  }
  // Serialize only the commit. Another process can sign out during either HTTP call.
  return withProfileRefreshLock(path + ".lock", async () => {
    const current = await stored(path);
    if (current?.auth.sessionId !== auth.sessionId) return null;
    if (!next) {
      await clearAuth(path);
      return null;
    }
    if (current.auth.expiresAt > next.expiresAt) return current.auth;
    await writeGrant(next, path, key);
    return next;
  });
}

export async function getFreshAuth(path: string, name: string, dir: string | undefined, auth: AuthData) {
  if (!auth.sessionId) return auth;
  const current = await stored(path);
  if (current?.auth.sessionId !== auth.sessionId) return null;
  const profiles = await loadProfiles({ configDir: dir, migrateLegacyFiles: false });
  if (sessionOrigin(profiles.profiles[name].platformUrl) !== current.key.origin) throw unavailable();
  if (current.auth.expiresAt - Date.now() > 300_000) return current.auth;
  const id = path + ":" + auth.sessionId;
  const existing = pending.get(id);
  if (existing) return existing;
  if (pending.size >= 64) throw unavailable();
  // Forwarders run in separate processes. Keep the exchange lock independent
  // of the commit lock so logout and replacement never wait for the network.
  const operation = withProfileRefreshLock(path + ".renew.lock", async () => {
    const latest = await stored(path);
    if (!latest?.auth.sessionId || latest.auth.sessionId !== auth.sessionId ||
        latest.key.origin !== current.key.origin || latest.key.privateKey !== current.key.privateKey) return null;
    if (latest.auth.expiresAt - Date.now() > 300_000) return latest.auth;
    return refresh(path, { ...latest.auth, sessionId: latest.auth.sessionId }, latest.key);
  });
  pending.set(id, operation);
  try {
    return await operation;
  } finally {
    pending.delete(id);
  }
}

export async function logoutSession(path: string, sessionId: string) {
  const prior = await withProfileRefreshLock(path + ".lock", async () => {
    const current = await stored(path);
    if (current?.auth.sessionId !== sessionId) return null;
    await clearAuth(path);
    return current;
  });
  if (!prior) return;
  const deadline = AbortSignal.timeout(5000);
  try {
    const { auth, key } = prior;
    const origin = sessionOrigin(key.origin);
    const grant = isExpired(auth) ? await exchange({ ...auth, sessionId }, key, deadline) : auth;
    if (!grant) return;
    const res = await fetch(origin + "/api/auth/sessions/" + sessionId, {
      method: "DELETE", redirect: "error", signal: deadline, headers: { Authorization: "Bearer " + grant.accessToken },
    });
    if (!res.ok && res.status !== 404) throw unavailable();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    console.error("Signed out locally. Remote sign-out could not be confirmed.");
  }
}
