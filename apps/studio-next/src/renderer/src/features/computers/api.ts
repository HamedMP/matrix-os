import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import { jsonOrNull } from "@/platform/json";

/**
 * The owner's side of "Bring your computers" (spec 2798, Figma 87.1-87.3): the platform's Studio
 * projections of the compute-node enrollment, reached through the renderer's own origin (the dev
 * server and studio:// forward `/api` to the door, which sends `/api/auth/compute-*` to the platform).
 *
 * Schemas are lenient where the platform reports facts it has not observed yet (null), and bounded
 * everywhere: nothing the platform sends reaches the UI unparsed.
 */

const TIMEOUT_MS = 10_000;
const Text = (max: number) => z.string().max(max);
const Bytes = z.number().nonnegative();

export const OS_VALUES = ["linux", "macos", "windows_wsl", "raspberry_pi"] as const;
export type ComputeOs = (typeof OS_VALUES)[number];
export type Footprint = "lightweight" | "full";
export type PairTransport = "tailscale" | "ssh";

export interface InstallOptions { os: ComputeOs; footprint: Footprint; transport: PairTransport; browserSidecar: boolean; keepAwake: boolean }

export const PAIR_CODE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

const InstallCommandSchema = z.object({
  command: Text(512),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  userCode: z.string().regex(PAIR_CODE),
  expiresAt: z.string().max(40),
});
export type InstallCommand = z.infer<typeof InstallCommandSchema>;

const PendingEnrollmentSchema = z.object({
  userCode: z.string().regex(PAIR_CODE),
  hostname: Text(64),
  os: z.enum(OS_VALUES),
  osLabel: Text(48).nullable(),
  arch: Text(16),
  cpuCores: z.number().int().positive().nullable(),
  ramBytes: Bytes.nullable(),
  diskFreeBytes: Bytes.nullable(),
  uid: z.number().int().nonnegative(),
  transport: Text(24),
  reachAddress: Text(64).nullable(),
  fingerprint: Text(80),
  handshakeVerified: z.boolean().nullable(),
  ipPrefix: Text(64),
  status: Text(16),
  expiresAt: z.string().max(40),
});
export type PendingEnrollment = z.infer<typeof PendingEnrollmentSchema>;

const DecisionSchema = z.object({ status: Text(16), nodeId: Text(128).nullable() });
export type EnrollmentDecision = z.infer<typeof DecisionSchema>;

export const CHECK_IDS = ["transport", "identity", "engine", "capacity", "power"] as const;
export type CheckState = "pending" | "running" | "ok" | "failed";
const ReadinessSchema = z.object({
  nodeId: Text(128),
  checks: z.array(z.object({ id: z.enum(CHECK_IDS), label: Text(60), state: z.enum(["pending", "running", "ok", "failed"]), detail: Text(160).nullable() })).max(8),
});
export type Readiness = z.infer<typeof ReadinessSchema>;

const CapacitySchema = z.object({
  memory: z.object({ totalBytes: Bytes, availableBytes: Bytes, swapUsedBytes: Bytes }),
  pressure: z.object({ kind: Text(16), someAvg10: z.number().optional(), macosLevel: Text(16).optional() }),
  pressureLevel: z.enum(["ok", "pressured", "critical"]),
  cpu: z.object({ cores: z.number().int().positive(), load1m: z.number().nonnegative() }),
  disk: z.object({ freeBytes: Bytes }),
  power: z.object({ onAc: z.boolean(), batteryPct: z.number().nullable(), lidInhibitActive: z.boolean() }),
  maxConcurrentAgents: z.number().int().nonnegative(),
});
export type Capacity = z.infer<typeof CapacitySchema>;

const IssueSchema = z.object({ kind: Text(32), message: Text(200), fixCommand: Text(200).nullable() });
export type ComputeIssue = z.infer<typeof IssueSchema>;

const ComputeNodeSchema = z.object({
  id: Text(128),
  displayName: Text(64),
  os: z.enum(OS_VALUES),
  osLabel: Text(48).nullable(),
  hardwareLabel: Text(32).nullable(),
  arch: Text(16),
  footprint: z.enum(["lightweight", "full"]),
  transport: Text(24),
  latencyMs: z.number().nonnegative().nullable(),
  profile: Text(16).nullable(),
  agentVersion: Text(32),
  updateAvailable: Text(32).nullable(),
  hasBrowser: z.boolean(),
  keepAwakeOnAc: z.boolean(),
  online: z.boolean(),
  runningAgents: z.number().int().nonnegative().nullable(),
  reclaimableBytes: Bytes.nullable(),
  lastSeenAt: z.string().max(40).nullable(),
  capacity: CapacitySchema.nullable(),
  issues: z.array(IssueSchema).max(8),
  revision: z.number().int().nonnegative(),
});
export type ComputeNode = z.infer<typeof ComputeNodeSchema>;
const NodeListSchema = z.object({ items: z.array(ComputeNodeSchema).max(256) });

/** Typed failures; the UI maps them to short copy and never shows server text. */
export type ComputeApiErrorCode = "not_found" | "forbidden" | "limited" | "conflict" | "unavailable" | "invalid";
export class ComputeApiError extends Error {
  constructor(readonly code: ComputeApiErrorCode) {
    super(`compute api: ${code}`);
    this.name = "ComputeApiError";
  }
}

function codeFor(status: number): ComputeApiErrorCode {
  if (status === 404) return "not_found";
  if (status === 401 || status === 403) return "forbidden";
  if (status === 429) return "limited";
  if (status === 409) return "conflict";
  if (status === 400 || status === 413) return "invalid";
  return "unavailable";
}

export type Fetcher = (path: string, init: { method: string; body?: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

const liveFetcher: Fetcher = async (path, init) => {
  const bearer = await currentBearer();
  return fetch(path, {
    method: init.method,
    headers: { authorization: `Bearer ${bearer}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(init.body !== undefined ? { body: init.body } : {}),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
};

async function call<T>(fetcher: Fetcher, schema: z.ZodType<T>, path: string, method: string, body?: unknown): Promise<T> {
  let response: Awaited<ReturnType<Fetcher>>;
  try {
    response = await fetcher(path, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  } catch (error: unknown) {
    console.warn("[computers] request failed", path, error instanceof Error ? error.name : "unknown");
    throw new ComputeApiError("unavailable");
  }
  if (response.status < 200 || response.status >= 300) throw new ComputeApiError(codeFor(response.status));
  const parsed = schema.safeParse(await jsonOrNull(response, "computers"));
  if (!parsed.success) {
    console.warn("[computers] unexpected response", path, parsed.error.issues.length);
    throw new ComputeApiError("unavailable");
  }
  return parsed.data;
}

const NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const Removed = z.object({ status: Text(24) });

export function createComputeApi(fetcher: Fetcher = liveFetcher) {
  return {
    installCommand: (options: InstallOptions) =>
      call(fetcher, InstallCommandSchema, "/api/auth/compute-enrollments/studio/install-command", "POST", options),
    lookup: (userCode: string) => {
      if (!PAIR_CODE.test(userCode)) return Promise.reject(new ComputeApiError("invalid"));
      return call(fetcher, PendingEnrollmentSchema, "/api/auth/compute-enrollments/studio/lookup", "POST", { userCode });
    },
    decide: (userCode: string, decision: "approve" | "deny") => {
      if (!PAIR_CODE.test(userCode)) return Promise.reject(new ComputeApiError("invalid"));
      return call(fetcher, DecisionSchema, "/api/auth/compute-enrollments/studio/decide", "POST", { userCode, decision });
    },
    listNodes: async () => (await call(fetcher, NodeListSchema, "/api/auth/compute-nodes/studio", "GET")).items,
    readiness: (nodeId: string) => {
      if (!NODE_ID.test(nodeId)) return Promise.reject(new ComputeApiError("invalid"));
      return call(fetcher, ReadinessSchema, `/api/auth/compute-nodes/studio/${encodeURIComponent(nodeId)}/readiness`, "GET");
    },
    remove: (nodeId: string, confirmName: string) => {
      if (!NODE_ID.test(nodeId)) return Promise.reject(new ComputeApiError("invalid"));
      return call(fetcher, Removed, `/api/auth/compute-nodes/${encodeURIComponent(nodeId)}`, "DELETE", { confirmName });
    },
  };
}
export type ComputeApi = ReturnType<typeof createComputeApi>;

/** Short copy for a failed call. */
export function errorCopy(error: unknown): string {
  const code = error instanceof ComputeApiError ? error.code : "unavailable";
  switch (code) {
    case "not_found": return "Code not found or expired.";
    case "forbidden": return "Not allowed for this account.";
    case "limited": return "Too many tries. Wait a minute.";
    case "conflict": return "Already handled elsewhere.";
    case "invalid": return "Check the code and try again.";
    default: return "Matrix can't reach the platform right now.";
  }
}
