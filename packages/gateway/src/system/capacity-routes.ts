import { readFile } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { Hono, type Context } from "hono";
import { lifecycleFlagOn, type FlagReader } from "../lifecycle/gate.js";
import { SystemCapacitySchema, type SystemCapacity } from "@matrix-os/contracts/lifecycle";

/**
 * `GET /api/system/capacity` (spec 2792 LC-24): memory from cgroup v2
 * (`memory.current` / `memory.max`, async reads) or the host when there is no
 * limit. Owner only. Sessions come from a WS-4 source when one is provided.
 */
export interface SessionCapacitySource {
  read(signal: AbortSignal): Promise<{ sessions: number; idleSessions: SystemCapacity["idleSessions"] }>;
}

const MIB = 1024 * 1024;

export async function readMemory(cgroupRoot = "/sys/fs/cgroup"): Promise<Pick<SystemCapacity, "memoryUsedMiB" | "memoryTotalMiB" | "source">> {
  try {
    const [current, max] = await Promise.all([
      readFile(`${cgroupRoot}/memory.current`, "utf8"),
      readFile(`${cgroupRoot}/memory.max`, "utf8"),
    ]);
    const used = Number(current.trim());
    const limit = max.trim() === "max" ? Number.NaN : Number(max.trim());
    if (Number.isFinite(used) && Number.isFinite(limit) && limit > 0) {
      return { memoryUsedMiB: Math.round(used / MIB), memoryTotalMiB: Math.max(1, Math.round(limit / MIB)), source: "cgroup" };
    }
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "EACCES") throw error;
  }
  return { memoryUsedMiB: Math.round((totalmem() - freemem()) / MIB), memoryTotalMiB: Math.max(1, Math.round(totalmem() / MIB)), source: "host" };
}

export function createCapacityRoutes(options: {
  runtimeOwnerId?: string;
  getOwnerId(c: Context): string | null;
  sessions?: () => SessionCapacitySource | null;
  cgroupRoot?: string;
  /** WS-2 feature gate (D25); falls back to MATRIX_FLAGS when absent. */
  flagOn?: FlagReader;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  const routes = new Hono();
  routes.get("/api/system/capacity", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!await lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle")) return c.json({ error: "unavailable" }, 503);
    const owner = options.getOwnerId(c);
    if (!owner) return c.json({ error: "unauthorized" }, 401);
    if (!options.runtimeOwnerId || owner !== options.runtimeOwnerId) return c.json({ error: "forbidden" }, 403);
    try {
      const memory = await readMemory(options.cgroupRoot);
      let sessions: Awaited<ReturnType<SessionCapacitySource["read"]>> | null = null;
      const source = options.sessions?.() ?? null;
      if (source) {
        try {
          sessions = await source.read(AbortSignal.timeout(2_000));
        } catch (error: unknown) {
          console.warn("[capacity] sessions unavailable", error instanceof Error ? error.name : typeof error);
        }
      }
      return c.json(SystemCapacitySchema.parse({
        ...memory, sessions: sessions?.sessions ?? null, idleSessions: sessions?.idleSessions ?? null, observedAt: now().toISOString(),
      }));
    } catch (error: unknown) {
      console.error("[capacity] read failed", error instanceof Error ? error.name : typeof error);
      return c.json({ error: "unavailable" }, 503);
    }
  });
  return routes;
}
