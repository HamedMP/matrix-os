/**
 * The main computer's client for the platform's identity and linked-account
 * routes (runtime token, primary slot): avatar put/remove for Slack, the
 * Slack and Linear link status of the owner's organization members, Linear
 * user lookup for manual links, and GitHub permission checks. Bounded
 * timeouts, no redirects, bounded responses validated with the contracts.
 * Every failure is a value, never a throw, and bodies are never logged.
 */
import {
  FACTORY_AVATAR_CONTENT_TYPES, FACTORY_RUNTIME_HEADERS, FactoryAvatarPutResponseSchema, FactoryGithubPermissionResponseSchema,
  FactoryLinearUserLookupResponseSchema, PLATFORM_FACTORY_PATHS, PlatformLinkedAccountsResponseSchema, factoryEmployeeAvatarPlatformPath,
  type FactoryAvatarType, type PlatformLinkedAccountsResponse,
} from "@matrix-os/contracts/factory";
import type { z } from "zod/v4";

export const FACTORY_IDENTITY_TIMEOUT_MS = 10_000;
export const FACTORY_AVATAR_UPLOAD_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 128 * 1024;

class OversizedResponseError extends Error {
  constructor() {
    super("response_too_large");
    this.name = "OversizedResponseError";
  }
}

/** Read at most `maxBytes` of a body, cancelling the stream once it is exceeded. */
async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await discardBody(response);
    throw new OversizedResponseError();
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new OversizedResponseError();
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

/** Release a body that is not read (errors, deletes) without buffering it. */
async function discardBody(response: Response): Promise<void> {
  await response.body?.cancel();
}

export type GithubPermission = "admin" | "maintain" | "write" | "triage" | "read" | "none";

export interface FactoryIdentityPlatform {
  putAvatar(employeeId: string, type: FactoryAvatarType, bytes: Uint8Array): Promise<{ ok: true; url: string } | { ok: false }>;
  deleteAvatar(employeeId: string): Promise<boolean>;
  linkedAccounts(): Promise<PlatformLinkedAccountsResponse | null>;
  linearUserLookup(email: string): Promise<
    | { ok: true; organizationId: string; linearUserId: string; displayName: string }
    | { ok: false; code: "link_not_found" | "linear_unavailable" }
  >;
  /** Null permission: GitHub did not say (or the repo is not connected); `ok: false`: the platform could not be asked. */
  githubPermission(repo: string, login: string): Promise<{ ok: true; permission: GithubPermission | null } | { ok: false }>;
}

export interface FactoryIdentityPlatformOptions {
  platformUrl: string;
  runtimeToken: string;
  machineId: string;
  slot: string;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}

export function createFactoryIdentityPlatform(options: FactoryIdentityPlatformOptions): FactoryIdentityPlatform {
  if (!options.platformUrl || !options.runtimeToken || !options.machineId || !options.slot) {
    throw new Error("Factory identity platform client is not configured");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? ((message: string) => console.warn(`[factory-identity] ${message}`));
  const headers = {
    authorization: `Bearer ${options.runtimeToken}`,
    [FACTORY_RUNTIME_HEADERS.machineId]: options.machineId,
    [FACTORY_RUNTIME_HEADERS.runtimeSlot]: options.slot,
  };

  async function call<T>(
    path: string,
    init: { method: string; body?: BodyInit; contentType?: string; timeoutMs?: number },
    schema: z.ZodType<T> | null,
  ): Promise<{ status: number; data: T | null } | null> {
    try {
      const response = await fetchImpl(new URL(path, options.platformUrl).toString(), {
        method: init.method,
        headers: { ...headers, ...(init.contentType ? { "content-type": init.contentType } : {}) },
        ...(init.body !== undefined ? { body: init.body } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(init.timeoutMs ?? FACTORY_IDENTITY_TIMEOUT_MS),
      });
      if (!response.ok || !schema) {
        await discardBody(response);
        return { status: response.status, data: null };
      }
      let text: string;
      try {
        text = await readBoundedText(response, MAX_RESPONSE_BYTES);
      } catch (error) {
        if (!(error instanceof OversizedResponseError)) throw error;
        log(`platform answered ${path} with an oversized body`);
        return { status: 502, data: null };
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        log(`platform answered ${path} with non-JSON`);
        return { status: 502, data: null };
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        log(`platform answer for ${path} did not fit the contract`);
        return { status: 502, data: null };
      }
      return { status: response.status, data: parsed.data };
    } catch (error) {
      log(`platform call ${path} failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      return null;
    }
  }

  return {
    async putAvatar(employeeId, type, bytes) {
      const result = await call(factoryEmployeeAvatarPlatformPath(employeeId), {
        method: "PUT", body: bytes as unknown as BodyInit, contentType: FACTORY_AVATAR_CONTENT_TYPES[type], timeoutMs: FACTORY_AVATAR_UPLOAD_TIMEOUT_MS,
      }, FactoryAvatarPutResponseSchema);
      return result?.data ? { ok: true, url: result.data.url } : { ok: false };
    },
    async deleteAvatar(employeeId) {
      const result = await call(factoryEmployeeAvatarPlatformPath(employeeId), { method: "DELETE" }, null);
      return Boolean(result && (result.status < 300 || result.status === 404));
    },
    async linkedAccounts() {
      const result = await call(PLATFORM_FACTORY_PATHS.linkedAccounts, { method: "GET" }, PlatformLinkedAccountsResponseSchema);
      return result?.data ?? null;
    },
    async linearUserLookup(email) {
      const result = await call(PLATFORM_FACTORY_PATHS.linearUserLookup, {
        method: "POST", body: JSON.stringify({ email }), contentType: "application/json",
      }, FactoryLinearUserLookupResponseSchema);
      if (result?.data) return { ok: true, ...result.data };
      return { ok: false, code: result?.status === 404 ? "link_not_found" : "linear_unavailable" };
    },
    async githubPermission(repo, login) {
      const result = await call(PLATFORM_FACTORY_PATHS.githubPermission, {
        method: "POST", body: JSON.stringify({ repo, login }), contentType: "application/json",
      }, FactoryGithubPermissionResponseSchema);
      if (result?.data) return { ok: true, permission: result.data.permission };
      // The repo is not connected on the platform: the login's permission cannot be learned.
      return result?.status === 404 ? { ok: true, permission: null } : { ok: false };
    },
  };
}
