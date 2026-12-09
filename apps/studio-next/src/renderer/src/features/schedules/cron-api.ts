import type { MatrixClient } from "@matrix-os/client";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import { isGatewayPath, joinGatewayPath } from "@/platform/gateway-path";

/**
 * A computer's schedules: the gateway's cron jobs (`/api/cron`). A job sends its message to the Matrix
 * agent on that computer at each run. Newer gateways keep an IANA time zone and a paused flag
 * (`PATCH /api/cron/:id`); older ones ignore both, which the page reports instead of pretending.
 */
const TIMEOUT_MS = 10_000;

export const CronJobSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  name: z.string().min(1).max(500),
  message: z.string().min(1).max(20_000),
  schedule: z.discriminatedUnion("type", [
    z.object({ type: z.literal("cron"), cron: z.string().max(128), timezone: z.string().max(64).optional() }),
    z.object({ type: z.literal("interval"), intervalMs: z.number().int().positive() }),
    z.object({ type: z.literal("once"), at: z.string().max(64) }),
  ]),
  createdAt: z.string().max(64),
  lastRunAt: z.string().max(64).optional(),
  paused: z.boolean().optional(),
});
export type CronJob = z.infer<typeof CronJobSchema>;
export type CronScheduleInput = CronJob["schedule"];

export class CronApiError extends Error {
  constructor(readonly status: number) { super(`cron ${status}`); }
}

const bases = new Map<string, Promise<string>>();
/** Where a computer's gateway answers from this origin ("" for the primary). */
export function computerBase(client: MatrixClient, slot: string): Promise<string> {
  if (slot === "primary") return Promise.resolve("");
  let base = bases.get(slot);
  if (!base) {
    base = client.computers.get(slot).then((item) => {
      const path = (item as { gatewayPath?: string | null }).gatewayPath ?? "";
      if (!path || !isGatewayPath(path)) throw new Error("computer has no gateway path");
      return path;
    });
    base.catch(() => bases.delete(slot));
    if (bases.size >= 32) bases.clear();
    bases.set(slot, base);
  }
  return base;
}

/** `/vm/alice?runtime=laptop` + `/1` -> `/vm/alice/api/cron/1?runtime=laptop`: the path goes before the base's query. */
export function cronUrl(base: string, path: string): string {
  return base ? joinGatewayPath(base, `/api/cron${path}`) : `/api/cron${path}`;
}

async function request(base: string, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${await currentBearer()}`);
  if (init.body) headers.set("content-type", "application/json");
  const response = await fetch(cronUrl(base, path), { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) {
    console.warn("[schedules] cron api", init.method ?? "GET", response.status);
    throw new CronApiError(response.status);
  }
  return response;
}

export async function listJobs(base: string): Promise<CronJob[]> {
  const body: unknown = await (await request(base, "")).json();
  const list = z.array(z.unknown()).max(500).parse(body);
  // One malformed job never hides the rest.
  return list.flatMap((item) => {
    const parsed = CronJobSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

export async function createJob(base: string, input: { name: string; message: string; schedule: CronScheduleInput }): Promise<CronJob> {
  return CronJobSchema.parse(await (await request(base, "", { method: "POST", body: JSON.stringify(input) })).json());
}

export async function setPaused(base: string, id: string, paused: boolean): Promise<CronJob> {
  return CronJobSchema.parse(await (await request(base, `/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ paused }) })).json());
}

export async function deleteJob(base: string, id: string): Promise<void> {
  await request(base, `/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function cronErrorMessage(error: unknown, action: "pause" | "create" | "delete" | "load"): string {
  const status = error instanceof CronApiError ? error.status : 0;
  if (action === "pause" && (status === 404 || status === 405)) return "This computer can't pause schedules yet. Update it first.";
  if (action === "pause" && status === 409) return "This one-time schedule has already passed.";
  if (action === "create" && status === 400) return "Check the schedule and try again.";
  if (status === 401 || status === 403) return "Sign in again to change schedules.";
  return action === "load" ? "Schedules didn't load. Try again." : "That didn't work. Try again.";
}
