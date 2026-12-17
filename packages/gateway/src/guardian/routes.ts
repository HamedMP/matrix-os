import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { GuardianVpsMessageSchema } from "@matrix-os/contracts/onboarding-guardian";
import { isRequestPrincipalError, mapRequestPrincipalError, requireRequestPrincipal } from "../request-principal.js";
import { timingSafeStringEquals } from "../security/timing-safe.js";
import { GUARDIAN_PROOF_HEADER, verifyGuardianMessageProof } from "./proof.js";
import { GuardianMuteNotSavedError, type GuardianRuntime } from "./runtime.js";

/**
 * Guardian routes (spec 2711).
 * - `POST /message`: platform only. Three layers: the per-handle bearer
 *   (`UPGRADE_TOKEN`), no owner-session headers, and a signed body proof
 *   (`./proof.ts`) that a browser behind the session proxy cannot produce.
 * - `GET /state`, `POST /mute`: the owner's session.
 */

export const GUARDIAN_MESSAGE_PATH = "/api/guardian/message";
const MESSAGE_BODY_LIMIT = 4096;
const MUTE_BODY_LIMIT = 1024;

// Defense in depth behind the central allowlist: printable ASCII, newline and ’ ‘ “ ” – — …
const GUARDIAN_TEXT_CHARS = /^[\x20-\x7E\n‘’“”–—…]+$/;
// Rendered as plain text: no markdown links or HTML tags, as the central check also refuses.
const MARKUP = /\]\(|<\/?[A-Za-z!]/;
const GuardianMessageBodySchema = GuardianVpsMessageSchema.refine(
  (message) => GUARDIAN_TEXT_CHARS.test(message.text) && !MARKUP.test(message.text),
);
const MuteBodySchema = z.strictObject({ muted: z.boolean() });

// Headers the platform's browser proxy adds to an owner's session; a direct platform call never sends them.
const OWNER_SESSION_HEADERS = ["x-platform-user-id", "x-platform-verified", "cookie"];

const invalid = (c: Context) => c.json({ error: "Invalid request" }, 400);
const tooLarge = (c: Context) => c.json({ error: "Request too large" }, 413);
const unavailable = (c: Context) => c.json({ error: "Service unavailable" }, 503);

/** JSON from exact body bytes; undefined for invalid UTF-8 or JSON. */
function parseJsonBytes(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch (error: unknown) {
    if (error instanceof SyntaxError || error instanceof TypeError) return undefined;
    throw error;
  }
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

export function createGuardianRoutes(options: {
  runtime: GuardianRuntime | null; env?: NodeJS.ProcessEnv; now?: () => number;
}): Hono {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const { runtime } = options;
  const app = new Hono();

  function platformAuthorized(c: Context): boolean {
    const token = env.UPGRADE_TOKEN;
    if (!token || OWNER_SESSION_HEADERS.some((name) => c.req.header(name) !== undefined)) return false;
    const authorization = c.req.header("authorization");
    return timingSafeStringEquals(authorization?.startsWith("Bearer ") ? authorization.slice(7) : null, token);
  }

  /** Null for the owner's session, otherwise the response that refuses the request. */
  function requireOwner(c: Context, guardian: GuardianRuntime): Response | null {
    try {
      const principal = requireRequestPrincipal(c);
      return guardian.ownerIds.has(principal.userId) ? null : c.json({ error: "Forbidden" }, 403);
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      const mapped = mapRequestPrincipalError(error);
      return c.json(mapped.body, mapped.status);
    }
  }

  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store, private");
    await next();
  });

  app.use("/message", async (c, next) => {
    if (!platformAuthorized(c)) return c.json({ error: "Unauthorized" }, 401);
    await next();
  });
  app.post("/message", bodyLimit({ maxSize: MESSAGE_BODY_LIMIT, onError: tooLarge }), async (c) => {
    if (!runtime) return unavailable(c);
    try {
      // Verify over the exact bytes received, before any parsing.
      const rawBody = new Uint8Array(await c.req.arrayBuffer());
      if (!verifyGuardianMessageProof({ header: c.req.header(GUARDIAN_PROOF_HEADER), key: env.UPGRADE_TOKEN ?? "",
        rawBody, nowMs: now() })) return c.json({ error: "Unauthorized" }, 401);
      const parsed = GuardianMessageBodySchema.safeParse(parseJsonBytes(rawBody));
      if (!parsed.success) return invalid(c);
      const result = await runtime.deliver(parsed.data);
      // 409 tells the platform this computer refused it (muted or over today's limit).
      if (result === "refused") return c.json({ error: "Refused" }, 409);
      return c.body(null, 204);
    } catch (error: unknown) {
      console.warn("[guardian] message delivery failed", errorName(error));
      return unavailable(c);
    }
  });

  app.get("/state", async (c) => {
    if (!runtime) return unavailable(c);
    const denied = requireOwner(c, runtime);
    if (denied) return denied;
    try {
      const snapshot = await runtime.snapshot();
      return c.json({ muted: snapshot.muted, messagesToday: snapshot.messagesToday });
    } catch (error: unknown) {
      console.warn("[guardian] state unavailable", errorName(error));
      return unavailable(c);
    }
  });

  app.post("/mute", bodyLimit({ maxSize: MUTE_BODY_LIMIT, onError: tooLarge }), async (c) => {
    if (!runtime) return unavailable(c);
    const denied = requireOwner(c, runtime);
    if (denied) return denied;
    try {
      const parsed = MuteBodySchema.safeParse(await readJson(c));
      if (!parsed.success) return invalid(c);
      await runtime.setMuted(parsed.data.muted);
      return c.json({ muted: parsed.data.muted });
    } catch (error: unknown) {
      // Already logged and undone by the runtime; 502 (not 503) so clients
      // report a failed save instead of hiding the setting.
      if (error instanceof GuardianMuteNotSavedError) return c.json({ error: "Not saved" }, 502);
      console.warn("[guardian] mute failed", errorName(error));
      return unavailable(c);
    }
  });

  return app;
}
