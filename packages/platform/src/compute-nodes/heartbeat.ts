import { ComputeNodeHeartbeatRequestSchema } from "@matrix-os/contracts/compute-nodes";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql } from "kysely";
import type { PlatformDB } from "../db.js";
import { recordHostHeartbeat } from "./host-grants.js";
import { admitComputeRequest } from "./compute-enrollment.js";

class HeartbeatTooSoon extends Error {}

export function createComputeHeartbeatRoutes(db: PlatformDB, enabled: () => Promise<boolean>) {
  const routes = new Hono();
  routes.post("/api/compute-nodes/heartbeat", bodyLimit({
    maxSize: 16 * 1024, onError: c => c.json({ error: "too_large" }, 413),
  }), async c => {
    if (!await enabled()) return c.json({ error: "unavailable" }, 503);
    const body = new Uint8Array(await c.req.arrayBuffer());
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof TypeError) return c.json({ error: "invalid_request" }, 400);
      throw error;
    }
    const report = ComputeNodeHeartbeatRequestSchema.safeParse(raw);
    if (!report.success) return c.json({ error: "invalid_request" }, 400);
    const { capacity, reach, agentVersion } = report.data;
    try {
      let withdrawn = false;
      const verified = await admitComputeRequest(db, c.req.raw, body, async (trx, node, timestampMs) => {
        const updated = await sql`UPDATE compute_nodes SET last_seen_at=clock_timestamp(), last_heartbeat_ms=${timestampMs},
        capacity=${JSON.stringify(capacity)}::jsonb, reach=${JSON.stringify(reach)}::jsonb, agent_version=${agentVersion},
        engine_version=${report.data.engineVersion ?? null},
        os_label=${report.data.osLabel ?? null}, machine_type=${report.data.machineType ?? null}
        WHERE id=${node.nodeId} AND owner_id=${node.owner} AND revoked_at IS NULL
          AND (last_seen_at IS NULL OR last_seen_at <= clock_timestamp() - interval '10 seconds')
          AND (last_heartbeat_ms IS NULL OR last_heartbeat_ms < ${timestampMs}) RETURNING id`.execute(trx.executor);
        if (!updated.rows.length) throw new HeartbeatTooSoon();
        withdrawn = await recordHostHeartbeat(trx, node, report.data.host) === "withdrawn";
      });
      return "node" in verified ? c.json({ status: "ok", displayName: verified.node.displayName, ...(withdrawn ? { host: "withdrawn" } : {}) }) : c.json(verified, 403);
    } catch (error) {
      if (error instanceof HeartbeatTooSoon) return c.json({ error: "limited" }, 429);
      throw error;
    }
  });
  return routes;
}
