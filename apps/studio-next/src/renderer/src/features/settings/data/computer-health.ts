import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";

/**
 * Readiness for a computer in the platform inventory (Settings · Computers detail): ask its own
 * gateway, through this origin with `?runtime=<slot>`, whether it answers, what it runs, and
 * whether its terminal engine lists workspaces. Paired matrix-node machines use the platform's
 * readiness route instead (computers feature).
 */

export type CheckState = "ok" | "failed" | "running";
export interface HealthCheck { id: "reachable" | "version" | "terminals"; title: string; detail: string; state: CheckState }

const SystemInfo = z.object({
  version: z.string().max(40).optional(),
  updateChannel: z.string().max(20).optional(),
  uptime: z.number().nonnegative().optional(),
  build: z.object({ sha: z.string().max(64).optional() }).partial().optional(),
}).passthrough();
const Workspaces = z.object({ workspaces: z.array(z.object({ tabs: z.array(z.unknown()).max(10_000).optional() }).passthrough()).max(1000) }).passthrough();

export interface HealthProbe {
  info: z.infer<typeof SystemInfo> | null;
  infoMs: number | null;
  terminals: { workspaces: number; tabs: number } | null;
}

async function get<T>(path: string, schema: z.ZodType<T>, slot: string): Promise<{ value: T; ms: number }> {
  const token = await currentBearer();
  const url = slot === "primary" ? path : `${path}${path.includes("?") ? "&" : "?"}runtime=${encodeURIComponent(slot)}`;
  const started = performance.now();
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`status ${response.status}`);
  const value = schema.parse(await response.json());
  return { value, ms: Math.round(performance.now() - started) };
}

export async function probeComputer(slot: string): Promise<HealthProbe> {
  const [info, terminals] = await Promise.allSettled([get("/api/system/info", SystemInfo, slot), get("/api/terminal/workspaces", Workspaces, slot)]);
  if (info.status === "rejected") console.warn("[settings] computer info unavailable", slot, info.reason instanceof Error ? info.reason.message : typeof info.reason);
  if (terminals.status === "rejected") console.warn("[settings] terminal engine unavailable", slot, terminals.reason instanceof Error ? terminals.reason.message : typeof terminals.reason);
  return {
    info: info.status === "fulfilled" ? info.value.value : null,
    infoMs: info.status === "fulfilled" ? info.value.ms : null,
    terminals: terminals.status === "fulfilled" ? { workspaces: terminals.value.value.workspaces.length, tabs: terminals.value.value.workspaces.reduce((sum, workspace) => sum + (workspace.tabs?.length ?? 0), 0) } : null,
  };
}

function uptime(seconds: number): string {
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86_400)}d`;
}

/** The three readiness rows from one probe (null = still checking). */
export function healthChecks(probe: HealthProbe | null): HealthCheck[] {
  if (!probe) {
    return [
      { id: "reachable", title: "Reachable", detail: "Checking", state: "running" },
      { id: "version", title: "Matrix version", detail: "Checking", state: "running" },
      { id: "terminals", title: "Terminals", detail: "Checking", state: "running" },
    ];
  }
  const info = probe.info;
  return [
    info
      ? { id: "reachable", title: "Reachable", detail: `Answered in ${probe.infoMs ?? 0} ms${info.uptime != null ? ` · up ${uptime(info.uptime)}` : ""}`, state: "ok" }
      : { id: "reachable", title: "Reachable", detail: "Didn't answer in 10 s", state: "failed" },
    info?.version
      ? { id: "version", title: "Matrix version", detail: [info.version, info.updateChannel, info.build?.sha?.slice(0, 7)].filter(Boolean).join(" · "), state: "ok" }
      : { id: "version", title: "Matrix version", detail: "Not reported", state: "failed" },
    probe.terminals
      ? { id: "terminals", title: "Terminals", detail: `${probe.terminals.tabs} ${probe.terminals.tabs === 1 ? "tab" : "tabs"} in ${probe.terminals.workspaces} ${probe.terminals.workspaces === 1 ? "project" : "projects"}`, state: "ok" }
      : { id: "terminals", title: "Terminals", detail: "Terminal engine didn't answer", state: "failed" },
  ];
}
