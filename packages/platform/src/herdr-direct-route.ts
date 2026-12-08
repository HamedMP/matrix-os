import { isIP } from "node:net";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  HERDR_DIRECT_WS_PATH, HerdrCertSha256Schema, HerdrDirectComputerIdSchema, HerdrDirectDescriptorSchema,
  HerdrHostHeaderSchema, HerdrTicketKeySchema, HerdrTlsServerNameSchema, issueHerdrTicket,
} from "@matrix-os/contracts/herdr-direct";
import type { ClerkAuth } from "./clerk-auth.js";
import { getActiveUserMachineByClerkId, getUserMachine, type PlatformDB } from "./db.js";
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type ServerFeatureFlags } from "./feature-flags/server-flags.js";
import { createBoundedRateLimiter } from "./request-admission.js";
import { createMetalHostsRepository } from "./substrates/metal-hosts-repository.js";

const PATH = "/api/computers/:computerId/herdr-route";
const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
const relay = { kind: "relay_only" } as const;
const ComputerParamSchema = z.strictObject({ computerId: HerdrDirectComputerIdSchema });
const EndpointSchema = z.strictObject({
  certSha256: HerdrCertSha256Schema,
  tlsServerName: HerdrTlsServerNameSchema.optional(),
  hostHeader: HerdrHostHeaderSchema.optional(),
});

export interface HerdrDirectComputer {
  computerId: string;
  ownerId: string;
  handle: string;
  status: string;
  substrate: string;
  publicIPv4: string | null;
  publicIPv6: string | null;
  ingressHost: string | null;
  tunnelHost: string | null;
}

function readIndex(value: string | undefined): Record<string, unknown> {
  if (!value || value.length > MAX_CONFIG_BYTES) return {};
  try {
    return z.record(z.string().max(128), z.unknown()).safeParse(JSON.parse(value)).data ?? {};
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

function endpoints(machine: HerdrDirectComputer, config: z.infer<typeof EndpointSchema>) {
  if (machine.status !== "running") return null;
  if (machine.substrate === "vps") {
    const authority = machine.publicIPv4 && isIP(machine.publicIPv4) === 4 ? machine.publicIPv4
      : machine.publicIPv6 && isIP(machine.publicIPv6) === 6 ? `[${machine.publicIPv6}]` : null;
    return authority && {
      authority, tlsServerName: config.tlsServerName ?? "app.matrix-os.com", certSha256: config.certSha256,
    };
  }
  if (machine.substrate === "metal" && config.hostHeader) {
    const authority = HerdrHostHeaderSchema.safeParse(machine.ingressHost).data;
    return authority && { authority, tlsServerName: authority.split(":")[0]!, certSha256: config.certSha256, hostHeader: config.hostHeader };
  }
  if (machine.substrate === "owned") {
    const authority = HerdrTlsServerNameSchema.safeParse(machine.tunnelHost).data;
    return authority && { authority, tlsServerName: authority, certSha256: config.certSha256 };
  }
  return null;
}

export function createHerdrDirectRoutes(options: {
  env: NodeJS.ProcessEnv;
  flags?: ServerFeatureFlags;
  now?: () => number;
  verifyOwner(c: Context): Promise<string | null>;
  loadComputer(computerId: string, ownerId: string): Promise<HerdrDirectComputer | null>;
}) {
  const app = new Hono();
  const limit = createBoundedRateLimiter(30);
  const keys = readIndex(options.env.HERDR_DIRECT_TICKET_KEY);
  const configuredEndpoints = readIndex(options.env.HERDR_DIRECT_ENDPOINTS);
  const now = options.now ?? Date.now;
  app.post(PATH, async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  }, bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: "invalid_request" }, 413) }), async (c) => {
    const params = ComputerParamSchema.safeParse(c.req.param());
    if (!params.success || new URL(c.req.url).search || c.req.raw.body !== null) {
      return c.json({ error: "invalid_request" }, 400);
    }
    try {
      const ownerId = await options.verifyOwner(c);
      if (!ownerId) return c.json({ error: "forbidden" }, 403);
      if (!limit.check(ownerId)) {
        c.header("Retry-After", "60");
        return c.json({ error: "rate_limited" }, 429);
      }
      const machine = await options.loadComputer(params.data.computerId, ownerId);
      if (!machine || machine.ownerId !== ownerId) return c.json({ error: "forbidden" }, 403);
      if (!await resolveRuntimeSwitch(options.flags, {
        flag: PLATFORM_FEATURE_FLAGS.terminalDirectLink, whenUnconfigured: false, whenUnknown: false,
      }, { distinctId: ownerId })) return c.json(relay);

      const key = HerdrTicketKeySchema.safeParse(keys[machine.computerId]);
      const config = EndpointSchema.safeParse(configuredEndpoints[machine.computerId]);
      if (!key.success || !config.success) return c.json(relay);
      const endpoint = endpoints(machine, config.data);
      if (!endpoint) return c.json(relay);
      const { authority, ...tls } = endpoint;
      const looksPerHandle = (value: string | undefined) =>
        value?.split(":")[0]?.split(".")[0]?.toLowerCase() === machine.handle.toLowerCase();
      if (looksPerHandle(authority) || looksPerHandle(tls.tlsServerName) || looksPerHandle(tls.hostHeader)) {
        return c.json(relay);
      }
      const url = `wss://${authority}${HERDR_DIRECT_WS_PATH}`;
      const issued = await issueHerdrTicket({ computerId: machine.computerId, ownerId }, key.data, now());
      const descriptor = HerdrDirectDescriptorSchema.safeParse({ url, ...tls, ...issued });
      return c.json(descriptor.data ?? relay);
    } catch (error: unknown) {
      // Only a constant path and error class can reach logs. The request URL,
      // signing material and descriptor are never included.
      console.warn("[herdr-direct] descriptor unavailable", error instanceof Error ? error.constructor.name : "UnknownError");
      return c.json({ error: "runtime_unavailable" }, 503);
    }
  });
  return app;
}

export function createPlatformHerdrDirectRoutes(options: {
  db: PlatformDB;
  clerkAuth?: ClerkAuth;
  env: NodeJS.ProcessEnv;
  flags?: ServerFeatureFlags;
}): Hono {
  const hosts = createMetalHostsRepository(options.db.executor);
  return createHerdrDirectRoutes({
    env: options.env, flags: options.flags,
    async verifyOwner(c) {
      const token = options.clerkAuth?.extractToken(c.req.header("authorization"), c.req.header("cookie"));
      const verified = token && await options.clerkAuth?.verify(token);
      return verified && verified.authenticated ? verified.userId ?? null : null;
    },
    async loadComputer(computerId, ownerId) {
      const machine = z.uuid().safeParse(computerId).success
        ? await getUserMachine(options.db, computerId)
        : await getActiveUserMachineByClerkId(options.db, ownerId, computerId);
      if (!machine || machine.deletedAt || machine.activationState !== "authorized" || machine.clerkUserId !== ownerId) return null;
      const host = machine.substrate === "metal" && machine.metalHostId ? await hosts.get(machine.metalHostId) : null;
      return {
        computerId: machine.machineId, ownerId: machine.clerkUserId, handle: machine.handle,
        status: machine.status, substrate: machine.substrate,
        publicIPv4: machine.publicIPv4, publicIPv6: machine.publicIPv6,
        ingressHost: host && host.status !== "down" ? host.ingressHost : null,
        tunnelHost: machine.privateAddress,
      };
    },
  });
}
