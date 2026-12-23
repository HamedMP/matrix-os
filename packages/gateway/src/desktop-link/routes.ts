// Desktop link routes (spec 2716): the machine list over HTTP and the
// `/ws/desktop-link` socket a desktop opens to this computer. A desktop links
// only as the device paired with this computer under 2698, at the current
// pairing revision, proved with its pairing key. Owner only: org members,
// collaborators, run-scoped agent tokens and previews are refused.
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { UpgradeWebSocket, WSContext } from "hono/ws";
import type { Kysely } from "kysely";
import { z } from "zod/v4";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  DESKTOP_LINK_ADMISSION_HEADER, DESKTOP_LINK_CLOSE, DESKTOP_LINK_CONTROL_MAX_BYTES, DESKTOP_LINK_PATH,
  DesktopLinkClientFrameSchema, DesktopLinkMachineListSchema, DesktopLinkProofFrameSchema, desktopLinkProofMessage,
  desktopLinkAdmissionMessage,
} from "@matrix-os/contracts/desktop-link";
import { DESKTOP_LINK_SEEN_INTERVAL_MS, DesktopPairingRepository, type DesktopPairingDatabase } from "../desktop-pairing/database.js";
import { verifyDeviceProof } from "../desktop-pairing/proof.js";
import { readDesktopPairingRuntime, type DesktopPairingRuntime } from "../desktop-pairing/runtime.js";
import { getOptionalRequestPrincipal, hasVerifiedRuntimeBearer, isLocalTerminalAgent, readVerifiedRuntimeJwtExpiry } from "../request-principal.js";
import { createDesktopLink, type DesktopLink } from "./link.js";
import { createDesktopLinkRegistry, type DesktopLinkRegistry } from "./registry.js";
import { addDesktopLinkTerminalRoutes, type DesktopTerminalVerbs, type DesktopTerminalWaiter } from "./terminal-routes.js";

export const DESKTOP_LINK_API_PREFIX = "/api/desktop-link";
const ADMISSION_TIMEOUT_MS = 10_000;
const MAX_TIMER_MS = 2_147_483_647;
const SESSION_CONTEXT = "desktopLinkSession";
const HerdrInventoryQuerySchema = z.tuple([z.literal("1")]).optional();
type DesktopLinkSession = { expiresAt: number; herdrInventory: boolean };
/** The largest binary frame a desktop may send: one herdr-core read, generously. */
export const DESKTOP_LINK_MAX_BINARY_BYTES = 4 * 1024 * 1024;
// Connection attempts, all devices together, per minute. A desktop reconnects with
// backoff; more than this is a loop or abuse.
const MAX_ADMISSIONS_PER_MINUTE = 30;

export type DesktopLinkConfig = DesktopPairingRuntime;

/**
 * The owner and computer this gateway serves, or null when the desktop link is
 * off or misconfigured. The link rides on 2698 pairing, so it needs the same
 * gate as the pairing routes: pairing on and a hosted primary or enrolled owned computer.
 */
export function readDesktopLinkConfig(env: NodeJS.ProcessEnv = process.env): DesktopLinkConfig | null {
  if (env.MATRIX_DESKTOP_LINK_ENABLED !== "1" || env.MATRIX_DESKTOP_PAIRING_ENABLED !== "1") return null;
  return readDesktopPairingRuntime(env);
}

/** The pairing routes' own gate (2698): only a signed-in desktop may open the link. */
function isPairingOwner(c: Context, ownerId: string): boolean {
  if (!hasVerifiedRuntimeBearer(c)) return false;
  const principal = getOptionalRequestPrincipal(c);
  return principal?.userId === ownerId && (principal.source === "jwt" || principal.source === "platform-verified");
}

function readSessionExpiry(c: Context, config: DesktopLinkConfig, key: string | undefined, now: number): number | null {
  if (!key) return null;
  const proof = c.req.header(DESKTOP_LINK_ADMISSION_HEADER);
  const parsed = proof && /^(\d{1,16})\.([a-f0-9]{64})$/.exec(proof);
  if (!parsed) return null;
  const attestedExpiry = Number(parsed[1]);
  if (!Number.isSafeInteger(attestedExpiry) || attestedExpiry <= now) return null;
  const expected = createHmac("sha256", key)
    .update(desktopLinkAdmissionMessage(config.ownerId, config.machineId, attestedExpiry)).digest();
  if (!timingSafeEqual(Buffer.from(parsed[2]!, "hex"), expected)) return null;
  const expiresAt = Math.min(attestedExpiry, readVerifiedRuntimeJwtExpiry(c) ?? Infinity);
  return expiresAt > now ? expiresAt : null;
}

/**
 * True only for the computer's owner signed in with a verified runtime bearer,
 * or a process in one of this computer's own terminals holding the local
 * token, which the auth middleware admits only on the desktop terminal routes.
 */
export function isDesktopLinkOwner(c: Context, ownerId: string): boolean {
  if (!hasVerifiedRuntimeBearer(c)) return false;
  if (isLocalTerminalAgent(c)) return true;
  const principal = getOptionalRequestPrincipal(c);
  // The same principals as 2698's pairing routes, so the Desktops group can remove
  // what it lists: never the bare gateway token, which no owner session carries.
  return principal?.userId === ownerId && (principal.source === "jwt" || principal.source === "platform-verified");
}

function ownerOnly(ownerId: string): MiddlewareHandler {
  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!isDesktopLinkOwner(c, ownerId)) return c.json({ error: "forbidden" }, 403);
    await next();
  };
}

async function parseJson<T>(c: Context, schema: z.ZodType<T>): Promise<T | undefined> {
  if (c.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") return undefined;
  try {
    const parsed = schema.safeParse(await c.req.json());
    return parsed.success ? parsed.data : undefined;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function wsText(data: unknown): string | null {
  return typeof data === "string" ? data : null;
}

function wsBinary(data: unknown): Buffer | null {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

export interface RegisterDesktopLinkOptions {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  /** Owner Postgres holding 2698's `desktop_pairings`, which the pairing routes create. */
  ownerDatabase: Kysely<DesktopPairingDatabase> | null;
  config: DesktopLinkConfig | null;
  /** Runtime transport key used to verify Platform's scoped rollout and session assertion. */
  admissionKey?: string;
  now?: () => number;
  registry?: DesktopLinkRegistry;
  log?: (message: string) => void;
  /** Terminal verbs and waits (2692), for keys, interrupt and wait on desktop terminals. */
  verbs?: DesktopTerminalVerbs;
  waiter?: DesktopTerminalWaiter;
}

/**
 * Registers the routes synchronously, so they sit in the router where the
 * caller puts them. Pairing reads that fail (no table yet, database down)
 * answer 503. Returns the registry, or null when the desktop link is off
 * (routes absent, 404) or there is no owner database (503).
 */
export function registerDesktopLinkRoutes(options: RegisterDesktopLinkOptions): DesktopLinkRegistry | null {
  const { app } = options;
  const config = options.config;
  const log = options.log ?? ((message: string) => console.warn(`[desktop-link] ${message}`));
  const now = options.now ?? Date.now;
  if (!config) return null;
  const { ownerId, machineId } = config;
  const owner = ownerOnly(ownerId);
  const unavailable = (c: Context) => c.json({ error: "unavailable" }, 503);
  const api = new Hono();
  api.use("*", owner);
  api.onError((error, c) => {
    log(`request failed: ${error.name}`);
    return unavailable(c);
  });
  app.use(DESKTOP_LINK_PATH, async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!isPairingOwner(c, ownerId)) return c.json({ error: "forbidden" }, 403);
    const expiresAt = readSessionExpiry(c, config, options.admissionKey, now());
    if (expiresAt === null) return c.json({ error: "forbidden" }, 403);
    const inventory = HerdrInventoryQuerySchema.safeParse(c.req.queries("herdrInventory"));
    if (!inventory.success) return c.json({ error: "invalid_request" }, 400);
    c.set(SESSION_CONTEXT as never, { expiresAt, herdrInventory: inventory.data !== undefined } satisfies DesktopLinkSession);
    await next();
  });

  if (!options.ownerDatabase) {
    api.all("*", unavailable);
    app.route(DESKTOP_LINK_API_PREFIX, api);
    app.get(DESKTOP_LINK_PATH, unavailable);
    return null;
  }
  const pairing = new DesktopPairingRepository(options.ownerDatabase, config);
  const registry = options.registry ?? createDesktopLinkRegistry({ now });
  registry.usePairing(() => pairing.read(), async (id, revision) => (await pairing.readReport(id, revision))?.name ?? null);
  const admissions: number[] = [];
  // When last-seen was last written for the paired device at its revision (D3):
  // at most once a minute. One entry: only the paired desktop links.
  let lastWrite: { key: string; at: number } | null = null;
  registry.observeSeen((link) => {
    const key = `${link.info.deviceId}:${link.info.revision}`;
    const at = now();
    if (lastWrite?.key === key && at - lastWrite.at < DESKTOP_LINK_SEEN_INTERVAL_MS) return;
    lastWrite = { key, at };
    pairing.touch(link.info.deviceId, link.info.revision, new Date(at)).catch((error: unknown) => {
      log(`last-seen update failed: ${error instanceof Error ? error.name : "UnknownError"}`);
    });
  });

  api.get("/machines", async (c) => {
    const state = await pairing.read();
    const deviceId = state.deviceId;
    const stored = deviceId ? await pairing.readReport(deviceId, state.revision) : null;
    return c.json(DesktopLinkMachineListSchema.parse({
      machineId,
      machines: deviceId ? [{
        deviceId,
        name: stored?.name ?? "Paired desktop",
        revision: state.revision,
        state: registry.online(deviceId) ? "online" : "offline",
        lastSeenAt: stored?.lastSeenAt?.toISOString() ?? null,
      }] : [],
    }));
  });

  addDesktopLinkTerminalRoutes(api, registry, { now, log, ...(options.verbs ? { verbs: options.verbs } : {}), ...(options.waiter ? { waiter: options.waiter } : {}) });
  // Hono copies a sub-app's routes when it is mounted, so mount after defining them.
  app.route(DESKTOP_LINK_API_PREFIX, api);

  // --- The link -----------------------------------------------------------

  app.get(DESKTOP_LINK_PATH, options.upgradeWebSocket((c) => {
    const { expiresAt, herdrInventory } = c.get(SESSION_CONTEXT as never) as DesktopLinkSession;
    let nonce = "";
    let link: DesktopLink | null = null;
    let admitting = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let expiryTimer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => { if (timer) clearTimeout(timer); timer = null; };
    const stopExpiry = () => { if (expiryTimer) clearTimeout(expiryTimer); expiryTimer = null; };
    const reject = (ws: WSContext, code: number) => { stop(); stopExpiry(); ws.close(code); };
    function rejectExpired(ws: WSContext): boolean {
      if (now() < expiresAt) return false;
      if (link) {
        stopExpiry();
        link.close(DESKTOP_LINK_CLOSE.auth);
        registry.closed(link);
      } else reject(ws, DESKTOP_LINK_CLOSE.auth);
      return true;
    }
    function scheduleExpiry(ws: WSContext): void {
      if (rejectExpired(ws)) return;
      expiryTimer = setTimeout(() => scheduleExpiry(ws), Math.min(MAX_TIMER_MS, expiresAt - now()));
      expiryTimer.unref?.();
    }

    async function admit(ws: WSContext, text: string): Promise<void> {
      admitting = true;
      let raw: unknown;
      try { raw = JSON.parse(text); } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
        reject(ws, DESKTOP_LINK_CLOSE.policy);
        return;
      }
      const proof = DesktopLinkProofFrameSchema.safeParse(raw);
      if (!proof.success) { reject(ws, DESKTOP_LINK_CLOSE.policy); return; }
      const { deviceId, revision, signature, name, app: client } = proof.data;
      // Only the paired device at exactly the current revision (2698).
      const publicKey = await pairing.readRegisteredKey(deviceId, revision);
      const message = desktopLinkProofMessage({ ownerId, machineId, deviceId, revision, nonce });
      if (!timer) return; // timed out while reading the key
      if (!publicKey || !verifyDeviceProof(deviceId, publicKey, signature, message)) {
        reject(ws, DESKTOP_LINK_CLOSE.auth);
        return;
      }
      // The pairing may have changed while the key was read: admit only at the current revision.
      const state = await pairing.read();
      if (!timer) return;
      if (rejectExpired(ws)) return;
      if (state.deviceId !== deviceId || state.revision !== revision) {
        reject(ws, DESKTOP_LINK_CLOSE.removed);
        return;
      }
      const socket = ws.raw as { bufferedAmount?: number } | undefined;
      const admitted = createDesktopLink({
        herdrInventory,
        info: { deviceId, revision, name, appVersion: client.version, os: client.os },
        transport: {
          sendText: (frame) => ws.send(frame),
          sendBinary: (bytes) => ws.send(new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength)),
          bufferedAmount: () => socket?.bufferedAmount ?? 0,
          close: (code) => ws.close(code),
        },
        now,
        log,
      });
      // Admission writes the report below, which counts as heard: the next last-seen write waits a minute.
      lastWrite = { key: `${deviceId}:${revision}`, at: now() };
      if (!registry.admit(admitted)) {
        // Shutting down, a newer pairing, or full.
        reject(ws, registry.draining() ? DESKTOP_LINK_CLOSE.going : DESKTOP_LINK_CLOSE.removed);
        return;
      }
      stop();
      link = admitted;
      admitted.send(herdrInventory ? { t: "ready", herdrInventory: true } : { t: "ready" });
      // The desktop's own name, stored for the paired device at this revision only (D3).
      pairing.describe(deviceId, revision, { name }, new Date(now())).catch((error: unknown) => {
        log(`device report update failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      });
    }

    return {
      onOpen(_event, ws) {
        if (rejectExpired(ws)) return;
        const at = now();
        while (admissions.length > 0 && at - admissions[0]! > 60_000) admissions.shift();
        if (admissions.length >= MAX_ADMISSIONS_PER_MINUTE) { ws.close(DESKTOP_LINK_CLOSE.rateLimited); return; }
        admissions.push(at);
        nonce = randomBytes(32).toString("base64url");
        timer = setTimeout(() => reject(ws, DESKTOP_LINK_CLOSE.auth), ADMISSION_TIMEOUT_MS);
        scheduleExpiry(ws);
        ws.send(JSON.stringify({ t: "challenge", nonce, machineId }));
      },
      onMessage(event, ws) {
        if (rejectExpired(ws)) return;
        const text = wsText(event.data);
        if (!link) {
          // Before admission only one small text frame, the proof, is accepted.
          if (admitting || text === null || Buffer.byteLength(text) > DESKTOP_LINK_CONTROL_MAX_BYTES) {
            reject(ws, DESKTOP_LINK_CLOSE.policy);
            return;
          }
          admit(ws, text).catch((error: unknown) => {
            log(`admission failed: ${error instanceof Error ? error.name : "UnknownError"}`);
            reject(ws, DESKTOP_LINK_CLOSE.going);
          });
          return;
        }
        if (text !== null) {
          if (Buffer.byteLength(text) > DESKTOP_LINK_CONTROL_MAX_BYTES) { link.close(DESKTOP_LINK_CLOSE.policy); return; }
          let raw: unknown;
          try { raw = JSON.parse(text); } catch (error: unknown) {
            if (!(error instanceof SyntaxError)) throw error;
            link.close(DESKTOP_LINK_CLOSE.policy);
            return;
          }
          const frame = DesktopLinkClientFrameSchema.safeParse(raw);
          if (!frame.success) { link.close(DESKTOP_LINK_CLOSE.policy); return; }
          link.receiveControl(frame.data);
          return;
        }
        const bytes = wsBinary(event.data);
        if (!bytes || bytes.length > DESKTOP_LINK_MAX_BINARY_BYTES) { link.close(DESKTOP_LINK_CLOSE.policy); return; }
        link.receiveBinary(bytes);
      },
      onClose() {
        stop();
        stopExpiry();
        if (link) registry.closed(link);
      },
      onError() {
        stop();
        stopExpiry();
        if (link) registry.closed(link);
      },
    };
  }));

  return registry;
}
