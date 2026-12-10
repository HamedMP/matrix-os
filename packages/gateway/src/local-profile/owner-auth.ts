import { timingSafeEqual } from "node:crypto";
import { IncomingMessage } from "node:http";
import type { Context, MiddlewareHandler } from "hono";
import { LocalComputerOwnerIdSchema } from "@matrix-os/contracts";
import { InvalidRequestPrincipalError, markVerifiedLocalOwner } from "../request-principal.js";

const privateHost = "localhost";
const bearerPattern = /^[A-Za-z0-9_-]{43}$/;
const foreignHeaders = /^(?:origin|forwarded|x-forwarded-.*|x-real-ip|cf-connecting-ip|x-platform-.*|tailscale-.*|x-clerk-user-id|x-matrix-(?:clerk-user-id|user-id|verified-human-device|native-app-session|human-unverified))$/i;

const unauthorized = (c: Context) => c.json({ error: "Unauthorized" }, 401);

/** Constructed by the supervisor-backed startup before listening. */
export function createLocalOwnerAuth(options: {
  ownerId: string;
  /** 32 random bytes, disclosed only by the descriptor-bound bootstrap exchange. */
  bearer: string;
  /** Bound to the private listener's real connection, never a request-supplied field. */
  isPrivateRequest: (incoming: IncomingMessage) => boolean;
}): MiddlewareHandler {
  const { ownerId, bearer, isPrivateRequest } = options;
  if (process.env.MATRIX_DEV_APP_AUTH_BYPASS !== undefined || process.env.MATRIX_AUTH_ALLOW_INSECURE_DEV !== undefined
    || !LocalComputerOwnerIdSchema.safeParse(ownerId).success || !bearerPattern.test(bearer)
    || Buffer.from(bearer, "base64url").toString("base64url") !== bearer || typeof isPrivateRequest !== "function") {
    throw new Error("Local computer authentication is unavailable");
  }
  const expected = Buffer.from(bearer);
  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    const incoming = (c.env as { incoming?: unknown } | undefined)?.incoming;
    if (!(incoming instanceof IncomingMessage) || !isPrivateRequest(incoming) || c.req.header("host") !== privateHost
      || Object.keys(incoming.headers).some(header => foreignHeaders.test(header))) return unauthorized(c);
    if (c.req.method === "GET" && c.req.path === "/health" && !c.req.header("upgrade")) {
      await next();
      return;
    }
    const auth = c.req.header("authorization");
    const presented = auth?.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!bearerPattern.test(presented) || !timingSafeEqual(Buffer.from(presented), expected)) return unauthorized(c);
    try { markVerifiedLocalOwner(c, ownerId); }
    catch (error: unknown) {
      if (error instanceof InvalidRequestPrincipalError) return unauthorized(c);
      throw error;
    }
    await next();
  };
}
