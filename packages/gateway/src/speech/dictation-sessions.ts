import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  DICTATION_STREAM_PATH,
  type CreateDictationSessionRequest,
  type CreateDictationSessionResponse,
} from "@matrix-os/contracts/speech-live";
import { VOICE_SESSION_LIMITS } from "@matrix-os/contracts/voice-session";
import { MAX_VOICE_TICKETS } from "../voice/live/tickets.js";

const MAX_ACTIVE_PER_OWNER = 2;
const MAX_ACTIVE_PER_GATEWAY = 4;
const NONCE_BYTES = 16;
const MAC_BYTES = 32;
const TICKET_CHARS = 64;
const TICKET_ALPHABET = /^[A-Za-z0-9_-]+$/;

interface Grant {
  ownerId: string;
  request: Readonly<CreateDictationSessionRequest>;
  epoch: number;
  expiresAt: number;
}

export interface DictationClaim {
  ok: true;
  id: string;
  request: Grant["request"];
  epoch: number;
  signal: AbortSignal;
  release(): void;
}

type Claim = DictationClaim | { ok: false; code: "invalid_ticket" | "session_limit_reached" | "unavailable" };

/** Local ticket redemption and socket capacity. The route must authorize the owner and chat before issuance. */
export function createDictationSessions({ now = Date.now }: { now?: () => number } = {}) {
  const key = randomBytes(32);
  const pending = new Map<string, Grant>();
  const active = new Map<string, { ownerId: string; abort(reason: "server_shutdown"): void }>();
  let accepting = true;
  let nextEpoch = 0;

  function sign(id: string, grant: Grant): Buffer {
    return createHmac("sha256", key)
      .update(JSON.stringify([DICTATION_STREAM_PATH, id, grant.ownerId, grant.epoch, grant.expiresAt]))
      .digest();
  }

  function sweep() {
    const time = now();
    for (const [id, grant] of pending) {
      if (grant.expiresAt <= time) pending.delete(id);
    }
  }

  return {
    issue(ownerId: string, request: CreateDictationSessionRequest): CreateDictationSessionResponse | null {
      if (!accepting) return null;
      sweep();
      if (pending.size >= MAX_VOICE_TICKETS) {
        const oldest = pending.keys().next().value;
        if (oldest !== undefined) pending.delete(oldest);
      }
      const nonce = randomBytes(NONCE_BYTES);
      const id = nonce.toString("base64url");
      const grant = {
        ownerId,
        request: Object.freeze({ ...request }),
        epoch: ++nextEpoch,
        expiresAt: now() + VOICE_SESSION_LIMITS.ticketTtlMs,
      };
      pending.set(id, grant);
      const ticket = Buffer.concat([nonce, sign(id, grant)]).toString("base64url");
      return { ticket, wsPath: DICTATION_STREAM_PATH, engine: "cloud_live" };
    },
    claim(ownerId: string, ticket: string): Claim {
      if (!accepting) return { ok: false, code: "unavailable" };
      if (ticket.length !== TICKET_CHARS || !TICKET_ALPHABET.test(ticket)) return { ok: false, code: "invalid_ticket" };
      const bytes = Buffer.from(ticket, "base64url");
      const id = bytes.subarray(0, NONCE_BYTES).toString("base64url");
      const grant = pending.get(id);
      if (!grant || grant.ownerId !== ownerId || bytes.length !== NONCE_BYTES + MAC_BYTES) {
        return { ok: false, code: "invalid_ticket" };
      }
      if (!timingSafeEqual(bytes.subarray(NONCE_BYTES), sign(id, grant))) return { ok: false, code: "invalid_ticket" };
      pending.delete(id);
      if (grant.expiresAt <= now()) return { ok: false, code: "invalid_ticket" };

      const ownedCount = [...active.values()].filter((session) => session.ownerId === ownerId).length;
      if (active.size >= MAX_ACTIVE_PER_GATEWAY || ownedCount >= MAX_ACTIVE_PER_OWNER) {
        return { ok: false, code: "session_limit_reached" };
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => abort("max_duration"), VOICE_SESSION_LIMITS.maxSessionMs);
      timeout.unref();
      function release() {
        clearTimeout(timeout);
        active.delete(id);
      }
      function abort(reason: "server_shutdown" | "max_duration") {
        release();
        controller.abort(reason);
      }
      active.set(id, { ownerId, abort });
      return { ok: true, id, request: grant.request, epoch: grant.epoch, signal: controller.signal, release };
    },
    sweep,
    close() {
      accepting = false;
      pending.clear();
      for (const session of active.values()) session.abort("server_shutdown");
    },
  };
}
