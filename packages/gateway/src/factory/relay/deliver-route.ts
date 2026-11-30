/**
 * `POST /api/internal/factory/deliver` (spec 2730 "Auth matrix"): the platform
 * relay calls it with a signed envelope header. Order: 64 KiB `bodyLimit`,
 * envelope (target machine, 5-minute window, signature over the body, nonce),
 * envelope type equals message type, contract schema, role allowlist, handler.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  FACTORY_DELIVER_PATH, FACTORY_ENVELOPE_HEADER, FACTORY_LIMITS, createFactoryNonceCache, decodeFactoryEnvelopeHeader,
  factoryErrorBody, parseFactoryRelayMessage, verifyFactoryEnvelope,
  type FactoryComputerRole, type FactoryNonceCache,
} from "@matrix-os/contracts/factory";
import { createFactoryDeliverDispatcher } from "./dispatch.js";
import type { FactoryDeliverHandlers } from "./types.js";

export interface FactoryDeliverVerifier {
  /** This computer's machine id; envelopes for any other target are refused. */
  machineId: string;
  /** This computer's per-machine relay secret (resolved per request so rotation needs no restart). */
  secret: string | (() => string | null);
  nonceCache?: FactoryNonceCache;
  now?: () => number;
}

export interface FactoryDeliverRouteOptions {
  verify: FactoryDeliverVerifier;
  /** `coordinator` on the primary computer, `runner` on employee computers. */
  role: FactoryComputerRole;
  handlers: FactoryDeliverHandlers;
  log?: (message: string, error?: unknown) => void;
}

export function createFactoryDeliverRoute(options: FactoryDeliverRouteOptions): Hono {
  const app = new Hono();
  const nonces = options.verify.nonceCache ?? createFactoryNonceCache();
  const now = options.verify.now ?? (() => Date.now());
  const dispatch = createFactoryDeliverDispatcher({ role: options.role, handlers: options.handlers, ...(options.log ? { log: options.log } : {}) });

  app.post(
    FACTORY_DELIVER_PATH,
    bodyLimit({ maxSize: FACTORY_LIMITS.relayBodyBytes, onError: (c) => c.json(factoryErrorBody("payload_too_large"), 413) }),
    async (c) => {
      const body = await c.req.text();
      const secret = typeof options.verify.secret === "function" ? options.verify.secret() : options.verify.secret;
      if (!secret) return c.json(factoryErrorBody("factory_unavailable"), 503);
      const envelope = decodeFactoryEnvelopeHeader(c.req.header(FACTORY_ENVELOPE_HEADER));
      const verified = verifyFactoryEnvelope(envelope, body, secret, now(), nonces, { targetMachineId: options.verify.machineId });
      if (!verified.ok) return c.json(factoryErrorBody(verified.code), 401);
      const parsed = parseFactoryRelayMessage(body);
      if (!parsed.ok) return c.json(factoryErrorBody(parsed.code), parsed.code === "payload_too_large" ? 413 : 400);
      if (parsed.message.type !== verified.envelope.type) return c.json(factoryErrorBody("envelope_invalid"), 401);
      const result = await dispatch(parsed.message, { slot: verified.envelope.originSlot });
      return c.json((result.body ?? { ok: true }) as Record<string, unknown>, result.status as ContentfulStatusCode);
    },
  );
  return app;
}
