/**
 * AI Employee avatars for Slack (spec 2730 "Employees"). Slack fetches a post's
 * `icon_url` from the public internet and cannot reach an owner's computer, so
 * the owner's main computer uploads each employee's avatar here:
 * - `PUT|DELETE /internal/factory/employee-avatars/:employeeId`: runtime token
 *   of the owner's primary computer only; PNG, JPEG or WebP of at most 512 KiB
 *   (checked by magic bytes); every upload rotates the unguessable token.
 * - `GET /factory/avatars/:token`: public, long-cached, immutable (a new image
 *   gets a new token). Unknown tokens answer 404; nothing lists avatars.
 * Rows hold only the image and its token, keyed by owner and employee.
 * Uploads hold the owner's account-deletion lock through the write and are
 * refused once deletion has started, so erasure cannot be outlived by a row.
 */
import { createHash, randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Kysely } from "kysely";
import {
  EmployeeIdSchema, FACTORY_AVATAR_CONTENT_TYPES, FACTORY_AVATAR_MAX_BYTES, FactoryAvatarPutResponseSchema, FactoryAvatarTokenSchema,
  PLATFORM_FACTORY_PATHS, factoryErrorBody, sniffAvatarType, type FactoryErrorCode,
} from "@matrix-os/contracts/factory";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { withAccountDeletionOwnerLock } from "../account-deletion/admission.js";
import type { PlatformDB } from "../db.js";
import { apiOrigin } from "../origins.js";
import { createFactoryRateLimiter, type FactoryRateLimiter } from "./relay-routes.js";
import { authenticateFactoryRuntime, factoryRuntimeHeaders } from "./runtime-auth.js";

/** Avatar writes per main computer per hour (a hire flow uploads a handful). */
export const FACTORY_AVATAR_WRITES_PER_HOUR = 120;
/** Avatars one owner may keep (one per non-retired employee in practice). */
export const FACTORY_AVATARS_PER_OWNER = 200;
/** The body limit leaves room above the image cap so an oversized image is refused by its size check, not a parse error. */
const AVATAR_BODY_LIMIT = FACTORY_AVATAR_MAX_BYTES + 1024;

type AvatarDb = {
  factory_employee_avatars: {
    owner_id: string; employee_id: string; token: string; content_type: string; bytes: Uint8Array; sha256: string;
    updated_at: Date | string;
  };
};

const avatars = (db: PlatformDB) => db.executor as unknown as Kysely<AvatarDb>;

/** The public origin avatar URLs use; Slack's `icon_url` is accepted only under it. */
export function factoryAvatarPublicOrigin(env: NodeJS.ProcessEnv): string {
  const configured = env.MATRIX_FACTORY_AVATAR_PUBLIC_ORIGIN?.trim();
  return configured ? new URL(configured).origin : apiOrigin(env);
}

/** `https://<origin>/factory/avatars/` — every public avatar URL starts with this. */
export function factoryAvatarUrlPrefix(origin: string): string {
  return `${new URL(origin).origin}${PLATFORM_FACTORY_PATHS.employeeAvatarPublic.replace(":token", "")}`;
}

/** True when `url` is exactly a public avatar URL on this origin (no query, fragment or extra path). */
export function isFactoryAvatarUrl(url: string, origin: string): boolean {
  const prefix = factoryAvatarUrlPrefix(origin);
  if (!url.startsWith(prefix)) return false;
  return FactoryAvatarTokenSchema.safeParse(url.slice(prefix.length)).success;
}

function fail(c: Context, code: FactoryErrorCode, status: ContentfulStatusCode) {
  c.header("Cache-Control", "no-store");
  return c.json(factoryErrorBody(code), status);
}

export function createFactoryEmployeeAvatarRoutes(deps: {
  db: PlatformDB;
  platformSecret: string;
  /** Public origin of avatar URLs (`factoryAvatarPublicOrigin`). */
  publicOrigin: string;
  /** Account-deletion configuration (`ACCOUNT_DELETION_SECRET`); defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  limiter?: FactoryRateLimiter;
  now?: () => Date;
  log?: (message: string) => void;
}): { app: Hono; limiter: FactoryRateLimiter } {
  const app = new Hono();
  const limiter = deps.limiter ?? createFactoryRateLimiter({ limit: FACTORY_AVATAR_WRITES_PER_HOUR, windowMs: 3_600_000 });
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((message: string) => console.warn(`[factory-avatars] ${message}`));
  const prefix = factoryAvatarUrlPrefix(deps.publicOrigin);
  const limit = bodyLimit({ maxSize: AVATAR_BODY_LIMIT, onError: (c) => fail(c, "payload_too_large", 413) });

  app.onError((error, c) => {
    log(`request failed: ${error.name}`);
    return fail(c, "internal_error", 500);
  });

  /** The owner of the calling main computer, or an error response. */
  async function mainComputer(c: Context): Promise<{ ownerId: string } | Response> {
    const auth = await authenticateFactoryRuntime({
      db: deps.db, platformSecret: deps.platformSecret, route: "employee-avatars", ...factoryRuntimeHeaders(c),
    });
    if (!auth.ok) return fail(c, auth.code, auth.status);
    if (auth.role !== "coordinator") return fail(c, "forbidden", 403);
    if (!limiter.take(auth.machine.machineId, now().getTime())) {
      c.header("Retry-After", "60");
      return fail(c, "rate_limited", 429);
    }
    return { ownerId: auth.machine.clerkUserId };
  }

  app.put(PLATFORM_FACTORY_PATHS.employeeAvatar, limit, async (c) => {
    const caller = await mainComputer(c);
    if (caller instanceof Response) return caller;
    const employee = EmployeeIdSchema.safeParse(c.req.param("employeeId"));
    if (!employee.success) return fail(c, "not_found", 404);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > FACTORY_AVATAR_MAX_BYTES) return fail(c, "avatar_invalid", 400);
    const type = sniffAvatarType(bytes);
    if (!type) return fail(c, "avatar_invalid", 400);
    const token = randomBytes(32).toString("base64url");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await deps.db.ready;
    const saved = await withAccountDeletionOwnerLock(deps.db, caller.ownerId, async (trx, admission) => {
      // Erasure holds the same lock while it deletes the owner's avatars; nothing new is admitted after it starts.
      if (!admission.newWorkAllowed) return "deleting" as const;
      // Serializes one owner's avatars so the per-owner cap holds under concurrent uploads.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`factory-avatars:${caller.ownerId}`}, 0))`.execute(trx.executor);
      const db = avatars(trx);
      const existing = await db.selectFrom("factory_employee_avatars").select("employee_id")
        .where("owner_id", "=", caller.ownerId).where("employee_id", "=", employee.data).executeTakeFirst();
      if (!existing) {
        const count = await db.selectFrom("factory_employee_avatars").select(sql<string>`count(*)`.as("count"))
          .where("owner_id", "=", caller.ownerId).executeTakeFirst();
        if (Number(count?.count ?? 0) >= FACTORY_AVATARS_PER_OWNER) return "full" as const;
      }
      await db.insertInto("factory_employee_avatars").values({
        owner_id: caller.ownerId, employee_id: employee.data, token, content_type: FACTORY_AVATAR_CONTENT_TYPES[type], bytes, sha256,
        updated_at: now().toISOString(),
      }).onConflict((oc) => oc.columns(["owner_id", "employee_id"]).doUpdateSet({
        token, content_type: FACTORY_AVATAR_CONTENT_TYPES[type], bytes, sha256, updated_at: now().toISOString(),
      })).execute();
      return "saved" as const;
    }, deps.env);
    if (saved === "deleting") return fail(c, "forbidden", 403);
    if (saved === "full") return fail(c, "rate_limited", 429);
    c.header("Cache-Control", "no-store");
    return c.json(FactoryAvatarPutResponseSchema.parse({ url: `${prefix}${token}` }), 200);
  });

  app.delete(PLATFORM_FACTORY_PATHS.employeeAvatar, limit, async (c) => {
    const caller = await mainComputer(c);
    if (caller instanceof Response) return caller;
    const employee = EmployeeIdSchema.safeParse(c.req.param("employeeId"));
    if (!employee.success) return fail(c, "not_found", 404);
    await deps.db.ready;
    const removed = await avatars(deps.db).deleteFrom("factory_employee_avatars")
      .where("owner_id", "=", caller.ownerId).where("employee_id", "=", employee.data).returning("employee_id").executeTakeFirst();
    c.header("Cache-Control", "no-store");
    return c.json({ removed: Boolean(removed) }, 200);
  });

  app.get(PLATFORM_FACTORY_PATHS.employeeAvatarPublic, async (c) => {
    const token = FactoryAvatarTokenSchema.safeParse(c.req.param("token"));
    const notFound = () => {
      c.header("Cache-Control", "no-store");
      c.header("X-Content-Type-Options", "nosniff");
      return c.body(null, 404);
    };
    if (!token.success) return notFound();
    await deps.db.ready;
    const row = await avatars(deps.db).selectFrom("factory_employee_avatars").select(["content_type", "bytes", "sha256"])
      .where("token", "=", token.data).executeTakeFirst();
    if (!row) return notFound();
    const etag = `"${row.sha256.slice(0, 32)}"`;
    const headers = {
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
      "Cross-Origin-Resource-Policy": "cross-origin",
    };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    const bytes = row.bytes instanceof Uint8Array ? row.bytes : new Uint8Array(row.bytes as ArrayLike<number>);
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { ...headers, "Content-Type": row.content_type, "Content-Length": String(bytes.byteLength) });
  });

  return { app, limiter };
}
