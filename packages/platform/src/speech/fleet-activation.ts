import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod/v4";
import { isMachineSpeechReady, readBoundedHostJson } from "./host-readiness.js";
import {
  buildPlatformSpeechRuntimeVerificationToken,
  buildPlatformVerificationToken,
} from "../platform-token.js";

const MachineSchema = z.object({
  machineId: z.string().min(1).max(160),
  clerkUserId: z.string().min(1).max(256),
  handle: z.string().min(1).max(63).regex(/^[a-z0-9][a-z0-9-]*$/),
  runtimeSlot: z.string().min(1).max(32).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/),
  runtimeTokenEpoch: z.number().int().min(1).max(2_147_483_647),
  publicIPv4: z.ipv4().nullable(),
}).strict();

export interface SpeechFleetActivationResult {
  activated: number;
  failed: number;
  results: Array<{
    machineId: string;
    handle: string;
    status: "activated" | "failed";
    error?: string;
  }>;
}

export interface SpeechFleetActivationPageResult extends SpeechFleetActivationResult {
  complete: boolean;
  nextCursor: string | null;
}

async function configured(response: Response, expectedRevision: string): Promise<boolean> {
  if (!response.ok) return false;
  try {
    const value = await readBoundedHostJson(response, 1024);
    const parsed = z.object({
      configured: z.boolean(),
      configurationRevision: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    }).strict().parse(value);
    return parsed.configured && parsed.configurationRevision === expectedRevision;
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError || error instanceof z.ZodError)) {
      console.warn("[platform-speech] activation verification parse failed", error instanceof Error ? error.name : "UnknownError");
    }
    return false;
  }
}

export async function activatePlatformSpeechFleet(options: {
  machines: readonly z.input<typeof MachineSchema>[];
  platformOrigin: string;
  platformSecret: string;
  runtimeSecret?: string;
  fetchImpl?: typeof fetch;
  fetchDispatcher?: import("undici").Dispatcher;
  wait?: (delayMs: number) => Promise<void>;
  verificationAttempts?: number;
  concurrency?: number;
  signal?: AbortSignal;
  /**
   * Reaches one runtime's gateway instead of its public IPv4 (a metal preview
   * through its host ingress, spec 2712). Adds the platform bearer itself.
   */
  hostFetch?: (request: { method: 'GET' | 'POST'; path: string; body?: string; signal: AbortSignal }) => Promise<Response>;
}): Promise<SpeechFleetActivationResult> {
  const machines = z.array(MachineSchema).max(500).parse(options.machines);
  const origin = new URL(options.platformOrigin);
  if (origin.protocol !== "https:" || origin.username || origin.password
    || origin.pathname !== "/" || origin.search || origin.hash || options.platformSecret.length < 32) {
    throw new Error("Speech fleet activation is misconfigured");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const wait = options.wait ?? ((delayMs: number) => delay(delayMs, undefined, { signal: options.signal }));
  const attempts = options.verificationAttempts ?? 12;
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 30) {
    throw new Error("Speech activation verification policy is invalid");
  }
  const concurrency = options.concurrency ?? 16;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
    throw new Error("Speech activation concurrency is invalid");
  }

  const activate = async (machine: z.output<typeof MachineSchema>) => {
    const base = machine.publicIPv4 ? `https://${machine.publicIPv4}:443` : null;
    if (!base && !options.hostFetch) {
      return { machineId: machine.machineId, handle: machine.handle, status: "failed" as const, error: "no IP" };
    }
    const authorization = `Bearer ${buildPlatformVerificationToken(machine.handle, options.platformSecret)}`;
    const runtimeToken = buildPlatformSpeechRuntimeVerificationToken({
      handle: machine.handle,
      machineId: machine.machineId,
      runtimeSlot: machine.runtimeSlot,
    }, options.runtimeSecret ?? options.platformSecret, machine.runtimeTokenEpoch);
    const expectedRevision = createHash("sha256")
      .update(`${machine.machineId}\0${machine.runtimeSlot}\0${origin.origin}\0${runtimeToken}`)
      .digest("hex");
    const requestOptions = () => ({
      headers: { authorization },
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
      redirect: "error" as const,
      ...(options.fetchDispatcher ? { dispatcher: options.fetchDispatcher } : {}),
    }) as RequestInit & { dispatcher?: import("undici").Dispatcher };
    const call = (method: "GET" | "POST", path: string, body?: string): Promise<Response> => {
      if (options.hostFetch) {
        const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
        return options.hostFetch({ method, path, signal, ...(body === undefined ? {} : { body }) });
      }
      return body === undefined
        ? fetchImpl(`${base}${path}`, { ...requestOptions(), method })
        : fetchImpl(`${base}${path}`, { ...requestOptions(), method, headers: { authorization, "content-type": "application/json" }, body });
    };
    try {
      options.signal?.throwIfAborted();
      const response = await call("POST", "/api/internal/platform-speech/config", JSON.stringify({
        machineId: machine.machineId,
        runtimeSlot: machine.runtimeSlot,
        enabled: true,
        origin: origin.origin,
        runtimeToken,
      }));
      if (!response.ok) {
        const rejectedStatus = response.status;
        await response.body?.cancel();
        if (rejectedStatus === 400 && await isMachineSpeechReady({
          machine,
          get: (path) => call("GET", path),
        })) {
          return { machineId: machine.machineId, handle: machine.handle, status: "activated" as const };
        }
        return { machineId: machine.machineId, handle: machine.handle, status: "failed" as const, error: `HTTP ${rejectedStatus}` };
      }
      await response.body?.cancel();
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        options.signal?.throwIfAborted();
        await wait(1_000);
        options.signal?.throwIfAborted();
        try {
          const status = await call("GET", "/api/internal/platform-speech/config");
          if (await configured(status, expectedRevision)) {
            return { machineId: machine.machineId, handle: machine.handle, status: "activated" as const };
          }
        } catch (error: unknown) {
          if (options.signal?.aborted || attempt === attempts - 1) throw error;
        }
      }
      return { machineId: machine.machineId, handle: machine.handle, status: "failed" as const, error: "verification timeout" };
    } catch (error: unknown) {
      return { machineId: machine.machineId, handle: machine.handle, status: "failed" as const, error: "request failed" };
    }
  };
  const results: SpeechFleetActivationResult["results"] = new Array(machines.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, machines.length) }, async () => {
    while (nextIndex < machines.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await activate(machines[index]!);
    }
  }));
  const activated = results.filter((result) => result.status === "activated").length;
  return { activated, failed: results.length - activated, results };
}
