import {
  type DesktopPairingActionProofSchema,
  DesktopPairingChallengeSchema,
  DesktopPairingStateSchema,
  OwnedMachineRuntimeSlotSchema,
  desktopPairingRevisionTag,
} from "@matrix-os/contracts";
import type { z } from "zod/v4";
import type { AuthService } from "../auth/auth-service";

const PAIRING_PATH = "/api/desktop-pairing";
const TIMEOUT_MS = 10_000;
const MAX_REPLY_BYTES = 4096;
const MAX_REPLY_CHUNKS = 256;

export type PairingAuth = Pick<AuthService, "getStatus" | "getToken" | "getGatewayOrigin">
  & Partial<Pick<AuthService, "issueRuntimeToken">>;
export type PairingState = z.infer<typeof DesktopPairingStateSchema>;

export class PairingBadGatewayError extends Error {}

export function isDesktopPairingRuntimeSlot(slot: string): boolean {
  return slot === "primary" || OwnedMachineRuntimeSlotSchema.safeParse(slot).success;
}

export function matchingPairingState(a: PairingState, b: PairingState): boolean {
  return a.machineId === b.machineId && a.deviceId === b.deviceId && a.revision === b.revision;
}

interface Authority {
  origin: string;
  ownerId: string;
  handle: string;
  runtimeSlot: string;
  generation: number;
  token: string;
}

function currentAuthority(auth: PairingAuth): Authority | null {
  const status = auth.getStatus();
  const token = auth.getToken();
  if (!status.signedIn || !token) return null;
  const origin = URL.parse(auth.getGatewayOrigin());
  if (!origin || origin.protocol !== "https:" || origin.pathname !== "/" || origin.search || origin.hash
      || origin.username || origin.password || origin.origin !== status.platformHost.replace(/\/$/, "")) return null;
  return {
    origin: origin.origin, ownerId: status.userId, handle: status.handle, runtimeSlot: status.runtimeSlot,
    generation: status.authGeneration, token,
  };
}

async function readPairingReply(response: Response, signal: AbortSignal) {
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!response.ok || mediaType !== "application/json" || !response.body
      || Number(response.headers.get("content-length")) > MAX_REPLY_BYTES) {
    await response.body?.cancel();
    throw new Error("Pairing response unavailable");
  }

  const reader = response.body.getReader();
  const bytes = Buffer.alloc(MAX_REPLY_BYTES);
  let offset = 0;
  let chunks = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return JSON.parse(bytes.subarray(0, offset).toString("utf8")) as unknown;
      if (++chunks > MAX_REPLY_CHUNKS || offset + value.byteLength > bytes.length) {
        throw new Error("Pairing response too large");
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    try {
      await reader.cancel();
    } catch (error: unknown) {
      if (!signal.aborted) throw error;
    } finally {
      reader.releaseLock();
    }
  }
}

export function createPairingTransport(auth: PairingAuth, fetchFn: typeof fetch, signal: AbortSignal) {
  const authority = currentAuthority(auth);
  if (!authority || !isDesktopPairingRuntimeSlot(authority.runtimeSlot)) return null;
  return runtimePairingTransport(auth, fetchFn, signal, authority, authority.runtimeSlot, authority.token);
}

/** Reconnect previously enabled links using the runtime-token broker, without switching the selected computer. */
export async function createLinkPairingTransport(auth: PairingAuth, fetchFn: typeof fetch, signal: AbortSignal, slot?: string) {
  const authority = currentAuthority(auth);
  if (!authority) return null;
  const runtimeSlot = slot ?? authority.runtimeSlot;
  if (!isDesktopPairingRuntimeSlot(runtimeSlot)) return null;
  signal.throwIfAborted();
  const token = runtimeSlot === authority.runtimeSlot ? authority.token : (await auth.issueRuntimeToken?.(runtimeSlot))?.accessToken;
  if (!token) return null;
  const transport = runtimePairingTransport(auth, fetchFn, signal, authority, runtimeSlot, token);
  transport.assertCurrent();
  return transport;
}

function runtimePairingTransport(auth: PairingAuth, fetchFn: typeof fetch, signal: AbortSignal,
  authority: Authority, runtimeSlot: string, token: string) {
  const { origin, ownerId, handle, generation } = authority;
  function assertCurrent() {
    signal.throwIfAborted();
    const active = currentAuthority(auth);
    if (!active || active.origin !== origin || active.handle !== handle || active.ownerId !== ownerId
        || active.runtimeSlot !== authority.runtimeSlot || active.generation !== generation || active.token !== authority.token) {
      throw new Error("Pairing session changed");
    }
  }

  async function request(path: string, method: string, options: {
    body?: object; ifMatch?: string; signal?: AbortSignal;
  } = {}) {
    assertCurrent();
    const { body, ifMatch } = options;
    const signals = [signal, AbortSignal.timeout(TIMEOUT_MS)];
    if (options.signal) signals.push(options.signal);
    const requestSignal = AbortSignal.any(signals);
    requestSignal.throwIfAborted();
    const url = new URL(path, origin);
    if (runtimeSlot !== "primary") url.searchParams.set("runtime", runtimeSlot);
    const response = await fetchFn(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(ifMatch === undefined ? {} : { "If-Match": ifMatch }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: requestSignal,
    });
    try {
      requestSignal.throwIfAborted();
      assertCurrent();
    } catch (error: unknown) {
      await response.body?.cancel();
      throw error;
    }
    if (path === PAIRING_PATH && method === "GET" && response.status === 502) {
      await response.body?.cancel();
      throw new PairingBadGatewayError("Pairing response unavailable");
    }
    const result = await readPairingReply(response, requestSignal);
    assertCurrent();
    return result;
  }

  return {
    origin,
    ownerId,
    runtimeSlot,
    assertCurrent,
    async read(signal?: AbortSignal) {
      return DesktopPairingStateSchema.parse(await request(PAIRING_PATH, "GET", { signal }));
    },
    async challenge(deviceId: string, revision: number) {
      return DesktopPairingChallengeSchema.parse(await request(`${PAIRING_PATH}/challenge`, "POST", { body: { deviceId, revision } }));
    },
    async pair(proof: { nonce: string; publicKey: string; signature: string }) {
      return DesktopPairingStateSchema.parse(await request(`${PAIRING_PATH}/pair`, "POST", { body: proof }));
    },
    async actionChallenge(deviceId: string, revision: number, signal?: AbortSignal) {
      return DesktopPairingChallengeSchema.parse(await request(
        `${PAIRING_PATH}/action-challenge`, "POST", { body: { deviceId, revision }, signal },
      ));
    },
    async verifyAction(proof: z.infer<typeof DesktopPairingActionProofSchema>, signal?: AbortSignal) {
      return DesktopPairingStateSchema.parse(await request(`${PAIRING_PATH}/verify-action`, "POST", { body: proof, signal }));
    },
    async revoke(state: { machineId: string; deviceId: string; revision: number }) {
      return DesktopPairingStateSchema.parse(await request(
        `${PAIRING_PATH}/${encodeURIComponent(state.deviceId)}`, "DELETE",
        { body: { revision: state.revision }, ifMatch: desktopPairingRevisionTag(state) },
      ));
    },
  };
}
