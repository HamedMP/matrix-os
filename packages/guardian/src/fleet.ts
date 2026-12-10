import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import type { GuardianDatabase } from "./db.js";

// Fleet patterns: distinct users per error class per UTC hour. The third distinct user in a window posts one fleet
// alert; once Slack confirms it, per-user Slack cases for that class stay paused until the alert is acknowledged, or
// for 24 h at most. An unconfirmed alert pauses nothing and the retry sweep posts it again. User messages never pause.

export const FLEET_ALERT_THRESHOLD = 3;
/** Distinct users tracked per window; past it the count stops growing (it is long past the threshold). */
const MAX_USERS_PER_WINDOW = 1000;
const USER_RETENTION_MS = 2 * 24 * 3_600_000;
const ACK_BODY_LIMIT = 1024;
/** An unacknowledged alert stops suppressing per-user cases after this long. */
const SUPPRESSION_MS = 24 * 3_600_000;
/** An alert claimed this long ago without a confirmed post is claimed again for a retry. */
const POST_RETRY_AFTER_MS = 2 * 60_000;
/** Same alphabet as sanitizeErrorClass. */
export const FleetErrorClassSchema = z.string().regex(/^[a-z0-9][a-z0-9_.:-]{0,79}$/);

export interface FleetResult {
  /** This call crossed the threshold and owns posting the one fleet alert. */
  alert: boolean;
  /** An earlier, posted and unacknowledged alert covers this class: skip the per-user Slack case. */
  suppressed: boolean;
  /** Distinct users for the class in the current window. */
  distinctUsers: number;
}

export interface FleetTracker {
  recordFleetSignal(errorClass: string, clerkUserId: string, now: Date): Promise<FleetResult>;
  /** Acknowledges every open alerted window for the class; returns how many windows. */
  ack(errorClass: string, now: Date): Promise<number>;
  /** Records Slack's confirmation for the alert of the window containing `at`. */
  markPosted(errorClass: string, at: Date): Promise<void>;
  /** Claims alerts from the last 24 h whose post Slack never confirmed, for one more post each. */
  claimUnposted(now: Date): Promise<Array<{ errorClass: string; windowStart: Date; count: number }>>;
}

function windowStart(now: Date): Date {
  const start = new Date(now.getTime());
  start.setUTCMinutes(0, 0, 0);
  return start;
}

export function createFleetTracker(db: Kysely<GuardianDatabase>): FleetTracker {
  return {
    async recordFleetSignal(errorClass, clerkUserId, now) {
      const window = windowStart(now);
      return db.transaction().execute(async trx => {
        await trx.deleteFrom("guardian_fleet_users")
          .where("window_start", "<", new Date(now.getTime() - USER_RETENTION_MS))
          .execute();
        // Counts a user only once per window: the insert wins or does nothing,
        // and only a winning insert increments the counter.
        const added = await sql<{ clerk_user_id: string }>`
          INSERT INTO guardian_fleet_users (error_class, window_start, clerk_user_id)
          SELECT ${errorClass}, ${window}, ${clerkUserId}
          WHERE COALESCE((SELECT count FROM guardian_fleet_alerts
            WHERE error_class = ${errorClass} AND window_start = ${window}), 0) < ${MAX_USERS_PER_WINDOW}
          ON CONFLICT DO NOTHING
          RETURNING clerk_user_id`.execute(trx);
        let distinctUsers: number;
        if (added.rows.length === 1) {
          const row = await trx.insertInto("guardian_fleet_alerts")
            .values({ error_class: errorClass, window_start: window, count: 1, acked_at: null, alerted_at: null, posted_at: null })
            .onConflict(oc => oc.columns(["error_class", "window_start"]).doUpdateSet({
              count: sql`guardian_fleet_alerts.count + 1`,
            }))
            .returning("count")
            .executeTakeFirstOrThrow();
          distinctUsers = row.count;
        } else {
          const row = await trx.selectFrom("guardian_fleet_alerts").select("count")
            .where("error_class", "=", errorClass).where("window_start", "=", window)
            .executeTakeFirst();
          distinctUsers = row?.count ?? 0;
        }
        // A posted, unacknowledged alert for the class (any window) from the last 24 h covers this signal (R25).
        const open = await trx.selectFrom("guardian_fleet_alerts")
          .select(eb => eb.fn.max("posted_at").as("posted_at"))
          .where("error_class", "=", errorClass)
          .where("posted_at", ">", new Date(now.getTime() - SUPPRESSION_MS))
          .where("acked_at", "is", null)
          .executeTakeFirst();
        const coveredAt = open?.posted_at ?? null;
        // A window past the threshold is marked alerted exactly once (the row
        // lock serializes racing callers). A window covered by an open alert is
        // marked silently with that alert's time, so acknowledging it does not
        // re-alert the window, and the silent mark expires with the alert.
        const claimed = await trx.updateTable("guardian_fleet_alerts")
          .set({ alerted_at: coveredAt ?? now, posted_at: coveredAt })
          .where("error_class", "=", errorClass)
          .where("window_start", "=", window)
          .where("count", ">=", FLEET_ALERT_THRESHOLD)
          .where("alerted_at", "is", null)
          .returning("error_class")
          .execute();
        const suppressed = coveredAt !== null;
        return { alert: claimed.length === 1 && !suppressed, suppressed, distinctUsers };
      });
    },

    async ack(errorClass, now) {
      const result = await db.updateTable("guardian_fleet_alerts")
        .set({ acked_at: now })
        .where("error_class", "=", errorClass)
        .where("alerted_at", "is not", null)
        .where("acked_at", "is", null)
        .returning("window_start")
        .execute();
      return result.length;
    },

    async markPosted(errorClass, at) {
      await db.updateTable("guardian_fleet_alerts").set({ posted_at: sql`alerted_at` })
        .where("error_class", "=", errorClass).where("window_start", "=", windowStart(at))
        .where("alerted_at", "is not", null).where("posted_at", "is", null)
        .execute();
    },

    async claimUnposted(now) {
      // Re-stamping alerted_at is the claim: a concurrent sweep re-checks the condition after the row lock and skips it.
      const rows = await db.updateTable("guardian_fleet_alerts").set({ alerted_at: now })
        .where("posted_at", "is", null).where("acked_at", "is", null)
        .where("alerted_at", "<", new Date(now.getTime() - POST_RETRY_AFTER_MS))
        .where("window_start", ">", new Date(now.getTime() - SUPPRESSION_MS))
        .returning(["error_class", "window_start", "count"])
        .execute();
      return rows.map(row => ({ errorClass: row.error_class, windowStart: new Date(row.window_start), count: row.count }));
    },
  };
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function tokenMatches(header: string | undefined, expected: string): boolean {
  if (!header?.toLowerCase().startsWith("bearer ")) return false;
  const provided = header.slice(7).trim();
  if (!provided) return false;
  // Equal-length digests, so the comparison leaks neither content nor length.
  return timingSafeEqual(digest(provided), digest(expected));
}

export interface FleetRouteOptions {
  serviceToken: string;
  fleet: Pick<FleetTracker, "ack">;
  now?: () => Date;
}

export function createFleetRoutes(options: FleetRouteOptions): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  app.post("/fleet/:errorClass/ack", bodyLimit({
    maxSize: ACK_BODY_LIMIT,
    onError: c => c.json({ error: "Payload too large" }, 413),
  }), async (c) => {
    if (!tokenMatches(c.req.header("authorization"), options.serviceToken)) return c.json({ error: "Unauthorized" }, 401);
    const errorClass = FleetErrorClassSchema.safeParse(c.req.param("errorClass"));
    if (!errorClass.success) return c.json({ error: "Invalid request" }, 400);
    try {
      const acknowledged = await options.fleet.ack(errorClass.data, now());
      return c.json({ ok: true, acknowledged });
    } catch (err: unknown) {
      console.error("[guardian] fleet ack failed:", err instanceof Error ? err.name : "unknown");
      return c.json({ error: "Unavailable" }, 503);
    }
  });
  return app;
}
