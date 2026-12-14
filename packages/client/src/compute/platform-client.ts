import { MatrixClientError, type ClientErrorCode } from "../errors.js";
import type { ComputeNodesClient } from "./compute-nodes-client.js";
import {
  ComputeNodeSchema, EnrollmentDecisionSchema, InstallCommandSchema, PendingEnrollmentSchema, ReadinessSchema,
} from "@matrix-os/contracts/compute-nodes";
import { z } from "zod/v4";

/**
 * How a host reaches the platform's owner routes for compute nodes (spec 2798): Web through a
 * same-origin fetch with its session, Electron through its platform client. Resolves the parsed JSON
 * body of a 2xx answer; throws `ComputePlatformHttpError` for any other status.
 */
export interface ComputePlatformTransport {
  send(method: "GET" | "POST" | "DELETE", path: string, body: unknown, signal?: AbortSignal): Promise<unknown>;
}

export class ComputePlatformHttpError extends Error {
  constructor(readonly status: number) {
    super(`Compute platform request failed (${status})`);
    this.name = "ComputePlatformHttpError";
  }
}

const ENROLLMENTS = "/api/auth/compute-enrollments";
const NODES = "/api/auth/compute-nodes";
const STATUS_CODES: Record<number, ClientErrorCode> = {
  400: "invalid_request", 401: "unauthorized", 403: "denied", 404: "not_found", 409: "conflict", 413: "too_large", 429: "busy",
};
const NodeListSchema = z.object({ items: z.array(ComputeNodeSchema).max(256) });

function typed(cause: unknown): MatrixClientError {
  if (cause instanceof MatrixClientError) return cause;
  if (cause instanceof ComputePlatformHttpError) return new MatrixClientError(STATUS_CODES[cause.status] ?? "unavailable", { cause });
  if (cause instanceof DOMException && (cause.name === "TimeoutError" || cause.name === "AbortError")) return new MatrixClientError("timeout", { cause });
  return new MatrixClientError("unavailable", { cause });
}

/** Studio's compute client on the platform's negotiated Studio projections of the one owner-bound enrollment and node. */
export function computeNodesClientFromPlatform(transport: ComputePlatformTransport): ComputeNodesClient {
  async function call<T>(schema: z.ZodType<T>, method: "GET" | "POST" | "DELETE", path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    let answer: unknown;
    try { answer = await transport.send(method, path, body, signal); }
    catch (cause: unknown) { throw typed(cause); }
    const parsed = schema.safeParse(answer);
    // A malformed answer never reaches the UI as data.
    if (!parsed.success) throw new MatrixClientError("unavailable");
    return parsed.data;
  }
  return {
    installCommand: (input, options) => call(InstallCommandSchema, "POST", `${ENROLLMENTS}/studio/install-command`, input, options?.signal),
    enrollments: {
      lookup: async (input, options) => {
        const path = `${ENROLLMENTS}/studio/lookup`;
        try {
          return await call(PendingEnrollmentSchema, "POST", path, input, options?.signal);
        } catch (cause) {
          // Older deployments reject the optional capability field on this read.
          if (!input.includeNetworkOffer || !(cause instanceof MatrixClientError) || cause.code !== "invalid_request") throw cause;
          return call(PendingEnrollmentSchema, "POST", path, { userCode: input.userCode }, options?.signal);
        }
      },
      decide: (input, options) => call(EnrollmentDecisionSchema, "POST", `${ENROLLMENTS}/studio/decide`, input, options?.signal),
    },
    readiness: (input, options) => call(ReadinessSchema, "GET", `${NODES}/studio/${encodeURIComponent(input.nodeId)}/readiness`, undefined, options?.signal),
    list: async (options) => (await call(NodeListSchema, "GET", `${NODES}/studio`, undefined, options?.signal)).items,
    // The platform has no rename or update route yet.
    update: () => Promise.reject(new MatrixClientError("unavailable")),
    remove: async (input, options) => {
      await call(z.unknown(), "DELETE", `${NODES}/${encodeURIComponent(input.nodeId)}`, { confirmName: input.confirmName }, options?.signal);
    },
  };
}
