/**
 * Spec 652 C4: the gateway's client for the platform push relay
 * (`POST /internal/containers/:handle/notifications/{push,dismiss}`) and the
 * startup selection between the direct Expo path and the relay.
 */
import { z } from "zod/v4";
import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import type { AttentionPush } from "./copy.js";

/** The relay accepts at most 16 phone hashes per call; the token store keeps 16 phones per owner. */
export const MAX_RELAY_PHONES = 16;
const RELAY_TIMEOUT_MS = 10_000;
/** Two retries inside one router attempt. Worst case 3 × 10 s + 4 s stays under the 60 s claim lease. */
const RELAY_RETRY_DELAYS_MS = [1_000, 3_000] as const;
const MAX_RELAY_RESPONSE_BYTES = 4 * 1024;
const DEFAULT_RETRY_AFTER_MS = 60_000;
const MAX_RETRY_AFTER_MS = 3_600_000;

const RelayCountSchema = z.number().int().min(0).max(1_000);
const RelayPhoneHashesSchema = z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(MAX_RELAY_PHONES);
/**
 * Relay contract 2 (spec 652 AC-21): `unmatched` holds only listed phones no account holds and none
 * the platform removed in the last 31 days, so they may get a direct send.
 */
const RelayResultSchema = z.object({
  contract: z.literal(2), accepted: RelayCountSchema, unmatched: RelayPhoneHashesSchema,
}).strict();
/**
 * The C3 platform's answer has no contract, and its `unmatched` also lists phones other accounts hold.
 * The platform did reach the other listed phones; none of `unmatched` may get a direct send.
 */
const UncontractedRelayResultSchema = z.object({ accepted: RelayCountSchema, unmatched: RelayPhoneHashesSchema }).strict();
/** The VPS bearer the internal guard accepts (`UPGRADE_TOKEN`): printable header characters only. Never logged. */
const RelayBearerSchema = z.string().min(1).max(512).regex(/^[\x21-\x7e]+$/);

export class NotificationTransportConfigError extends Error {
  constructor() {
    super("Notification transport is misconfigured");
    this.name = "NotificationTransportConfigError";
  }
}

export type NotificationTransportSelection =
  | { kind: "direct" }
  | { kind: "relay"; platformUrl: URL; handle: string; token: string; runtimeSlot?: string };

function platformOrigin(raw: string | undefined): URL | null {
  if (!raw || raw.length > 2_048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:"))
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
  return url;
}

/**
 * `MATRIX_NOTIFICATIONS_TRANSPORT`: unset or `direct` keeps the direct Expo path; `relay` needs
 * `PLATFORM_INTERNAL_URL`, `UPGRADE_TOKEN` and `MATRIX_HANDLE`. Anything else throws, so a broken
 * selection fails gateway startup instead of failing at send time. Env only: the gateway has no
 * server-side feature-flag client yet (docs/dev/feature-flags.md).
 */
export function resolveNotificationTransportSelection(env: NodeJS.ProcessEnv): NotificationTransportSelection {
  const selected = env.MATRIX_NOTIFICATIONS_TRANSPORT ?? "";
  if (selected === "" || selected === "direct") return { kind: "direct" };
  if (selected !== "relay") throw new NotificationTransportConfigError();
  const platformUrl = platformOrigin(env.PLATFORM_INTERNAL_URL);
  const handle = MatrixComputerHandleSchema.safeParse(env.MATRIX_HANDLE);
  const token = RelayBearerSchema.safeParse(env.UPGRADE_TOKEN);
  if (!platformUrl || !handle.success || !token.success) throw new NotificationTransportConfigError();
  const runtimeSlot = MatrixComputerRuntimeSlotSchema.safeParse(env.MATRIX_RUNTIME_SLOT);
  return { kind: "relay", platformUrl, handle: handle.data, token: token.data,
    ...(runtimeSlot.success ? { runtimeSlot: runtimeSlot.data } : {}) };
}

/** Everything the platform needs to build the direct path's Expo message for each matched device. */
export interface RelayPushBody {
  eventId: string; kind: AttentionPush["kind"]; title: string; body: string; target: AttentionPush["target"];
  /** At most 64 characters: a longer chat or thread id is sent as its lowercase SHA-256 hex, on both paths. */
  collapseKey: string;
  /**
   * `"high"` means "deliver as Time Sensitive" (`interruptionLevel: "time-sensitive"`, otherwise `"active"`);
   * the owner's Time Sensitive switch has already been applied. It is not the event's own urgency. The Android
   * channel comes from `kind`: `replies` for `reply_finished` and `run_failed`, `attention` for the rest.
   */
  urgency: "high" | "normal";
  badge: number; expiresAt: string; phones: string[];
  /** The owner's sound switch: `true` sends `sound: "default"`, `false` sends `sound: null`. */
  sound: boolean; runtimeSlot?: string;
}
export interface RelayDismissBody { eventIds: string[]; phones: string[]; badge: number; runtimeSlot?: string }

export type RelayOutcome =
  /**
   * A 2xx: the platform reached the listed phones outside `unmatched`. `unmatchedVerified` is true only on
   * a contract-2 answer, the only one whose `unmatched` phones may get a direct send.
   */
  | { type: "accepted"; accepted: number; unmatched: string[]; unmatchedVerified: boolean }
  | { type: "rate_limited"; retryAt: number }
  | { type: "rejected"; status: number }
  /**
   * 401 or 403: the platform does not accept this computer right now (a bearer it rejects, or no running
   * machine record while the computer starts or updates). No phone gets a direct send; the event waits.
   */
  | { type: "computer_refused"; status: 401 | 403 }
  /** A 2xx whose result cannot be read: the platform may have sent, so no direct send. */
  | { type: "unreadable" }
  /** 5xx, timeout or network failure after every retry. */
  | { type: "unavailable" };

export interface PlatformRelayClient {
  push(body: RelayPushBody): Promise<RelayOutcome>;
  dismiss(body: RelayDismissBody): Promise<RelayOutcome>;
}

function retryAfterMs(value: string | null): number {
  const trimmed = value?.trim() ?? "";
  if (!/^\d{1,7}$/.test(trimmed)) return DEFAULT_RETRY_AFTER_MS;
  return Math.min(Math.max(Number(trimmed) * 1_000, 1_000), MAX_RETRY_AFTER_MS);
}

export function createPlatformRelayClient(options: {
  platformUrl: URL; handle: string; token: string;
  now?: () => number; sleep?: (ms: number) => Promise<void>; timeoutMs?: number; logger?: Pick<Console, "warn">;
}): PlatformRelayClient {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); }));
  const timeoutMs = options.timeoutMs ?? RELAY_TIMEOUT_MS;
  const warn = (message: string) => (options.logger ?? console).warn(`[notifications] ${message}`);
  const errorName = (error: unknown) => error instanceof Error ? error.name : "UnknownError";

  async function discard(response: Response): Promise<void> {
    try {
      await response.body?.cancel();
    } catch (error: unknown) {
      warn(`Platform relay response discard failed: ${errorName(error)}`);
    }
  }

  async function readResult(response: Response): Promise<unknown> {
    const declared = Number(response.headers.get("content-length"));
    if (!response.body || (Number.isFinite(declared) && declared > MAX_RELAY_RESPONSE_BYTES)) {
      await discard(response);
      return undefined;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = []; // At most 4 KiB, discarded after parsing.
    let bytes = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > MAX_RELAY_RESPONSE_BYTES) {
          await reader.cancel();
          return undefined;
        }
        chunks.push(next.value);
      }
      return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
    } catch (error: unknown) {
      warn(`Platform relay result unreadable: ${errorName(error)}`);
      return undefined;
    } finally {
      reader.releaseLock();
    }
  }

  async function attempt(url: URL, payload: string): Promise<RelayOutcome | "retry"> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json", accept: "application/json" },
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error: unknown) {
      warn(`Platform relay unreachable: ${errorName(error)}`);
      return "retry";
    }
    if (response.ok) {
      const body = await readResult(response);
      const result = RelayResultSchema.safeParse(body);
      if (result.success) {
        return { type: "accepted", accepted: result.data.accepted, unmatched: result.data.unmatched, unmatchedVerified: true };
      }
      const uncontracted = UncontractedRelayResultSchema.safeParse(body);
      if (uncontracted.success) {
        warn("Platform relay answered without the ownership contract; no direct send");
        return { type: "accepted", ...uncontracted.data, unmatchedVerified: false };
      }
      warn("Platform relay returned an unreadable result");
      return { type: "unreadable" };
    }
    await discard(response);
    if (response.status === 429) return { type: "rate_limited", retryAt: now() + retryAfterMs(response.headers.get("retry-after")) };
    if (response.status === 401 || response.status === 403) {
      warn(`Platform relay refused this computer: HTTP ${response.status}; waiting`);
      return { type: "computer_refused", status: response.status === 401 ? 401 : 403 };
    }
    if (response.status >= 400 && response.status < 500) {
      warn(`Platform relay refused the request: HTTP ${response.status}`);
      return { type: "rejected", status: response.status };
    }
    warn(`Platform relay unavailable: HTTP ${response.status}`);
    return "retry";
  }

  async function call(path: "push" | "dismiss", body: RelayPushBody | RelayDismissBody): Promise<RelayOutcome> {
    const url = new URL(`/internal/containers/${encodeURIComponent(options.handle)}/notifications/${path}`, options.platformUrl);
    const payload = JSON.stringify(body);
    for (let tries = 0; ; tries++) {
      const outcome = await attempt(url, payload);
      if (outcome !== "retry") return outcome;
      const delay = RELAY_RETRY_DELAYS_MS[tries];
      if (delay === undefined) return { type: "unavailable" };
      await sleep(delay);
    }
  }

  return {
    push: body => call("push", body),
    dismiss: body => call("dismiss", body),
  };
}
