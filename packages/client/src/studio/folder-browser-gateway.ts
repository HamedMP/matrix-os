import { z } from "zod/v4";
import { ChatDefaultsWriteTargetSchema, ProjectIdSchema, type ChatDefaultsWriteTarget } from "@matrix-os/contracts";
import {
  StudioComputerIdSchema, StudioCreateFolderRequestSchema, StudioFolderBrowserErrorCodeSchema, StudioFolderPathSchema,
  StudioListFoldersRequestSchema, parseStudioCreateFolderResult, parseStudioListFoldersResult,
  type StudioCreateFolderRequest, type StudioCreateFolderResult, type StudioFolderBrowserErrorCode, type StudioFolderListPort,
  type StudioListFoldersRequest, type StudioListFoldersResult,
} from "@matrix-os/contracts/studio";

const TIMEOUT_MS = 10_000;
const MAX_REPLY_BYTES = 512 * 1024;
const MAX_BOUND_PATH_LENGTH = 2_048;
const locationSchema = z.strictObject({ computerId: StudioComputerIdSchema, path: StudioFolderPathSchema });
const receiptSchema = z.strictObject({
  path: StudioFolderPathSchema,
  projectId: ProjectIdSchema,
  projectSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
});
const pathSchema = z.strictObject({ path: StudioFolderPathSchema });
type FolderFailure = { status: "error"; code: StudioFolderBrowserErrorCode };
export type GatewayFolderOpenResult = FolderFailure | (z.infer<typeof receiptSchema> & { status: "ok"; computerId: string });
export type GatewayFolderBrowserRequest = (path: string, init: {
  method: "GET" | "POST";
  expectedTarget: true;
  signal: AbortSignal;
  body?: unknown;
}) => Promise<Response | null>;

export interface GatewayFolderBrowser extends StudioFolderListPort {
  mkdir(request: StudioCreateFolderRequest, signal?: AbortSignal): Promise<StudioCreateFolderResult>;
  openFolder(request: Pick<StudioListFoldersRequest, "computerId" | "path">, signal?: AbortSignal): Promise<GatewayFolderOpenResult>;
}

/** Inspects the folder named by the host's current computer binding. */
export function studioFolderMetadataPath(path: string, includeRepositoryProof = false): string {
  return `/api/projects/folder-metadata?path=${encodeURIComponent(path)}${includeRepositoryProof ? "&repo=link-v1" : ""}`;
}

function failure(code: StudioFolderBrowserErrorCode): FolderFailure {
  return { status: "error", code };
}

function gatewayError(status: number, payload: unknown): FolderFailure {
  const raw = payload && typeof payload === "object" ? payload as { error?: { code?: unknown }; status?: unknown; code?: unknown } : null;
  const code = raw?.status === "error" ? raw.code : raw?.error?.code;
  const safe = StudioFolderBrowserErrorCodeSchema.safeParse(code);
  if (safe.success) return failure(safe.data);
  if (code === "invalid_parent") return failure("invalid_path");
  if (code === "folder_request_conflict") return failure("request_conflict");
  if (status === 401 || status === 403) return failure("forbidden");
  if (status === 404) return failure("not_found");
  if (status === 408 || status === 504) return failure("timeout");
  if (status === 409) return failure("target_changed");
  return failure("unavailable");
}

async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > MAX_REPLY_BYTES) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

/** The caller supplies one verified ComputerBinding transport. This adapter cannot resolve another runtime. */
export function createGatewayFolderBrowser(options: {
  target: ChatDefaultsWriteTarget & { computerId: string };
  request: GatewayFolderBrowserRequest;
  isCurrent: () => boolean;
  timeoutMs?: number;
}): GatewayFolderBrowser {
  const { computerId, ...identity } = options.target;
  const admitted = computerId === `computer:${identity.runtimeSlot}`
    && StudioComputerIdSchema.safeParse(computerId).success
    && ChatDefaultsWriteTargetSchema.safeParse(identity).success;
  const current = (desired: string) => admitted && desired === computerId && options.isCurrent();

  async function send(path: string, body: unknown, signal: AbortSignal) {
    if (!current(computerId) || signal.aborted) return failure("target_changed");
    const response = await options.request(path, {
      method: body === undefined ? "GET" : "POST", expectedTarget: true, signal, ...(body === undefined ? {} : { body }),
    });
    if (!response || !current(computerId) || signal.aborted) {
      await response?.body?.cancel();
      return failure("target_changed");
    }
    let payload: unknown = null;
    try { payload = await boundedJson(response, signal); }
    catch (error: unknown) {
      if (response.ok || signal.aborted) throw error;
    }
    return response.ok ? { status: "ok" as const, payload } : gatewayError(response.status, payload);
  }

  function perform<T>(
    desired: string, signal: AbortSignal | undefined, operation: (bound: AbortSignal) => Promise<T>,
  ): Promise<T | FolderFailure> {
    if (!current(desired) || signal?.aborted) return Promise.resolve(failure("target_changed"));
    const deadline = AbortSignal.timeout(Math.max(1, Math.min(options.timeoutMs ?? TIMEOUT_MS, TIMEOUT_MS)));
    const bound = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const cancelled = () => failure(!current(desired) || signal?.aborted ? "target_changed" : "timeout");
    return new Promise<T | FolderFailure>((done) => {
      const settle = (result: T | FolderFailure) => {
        bound.removeEventListener("abort", onAbort);
        done(result);
      };
      const onAbort = () => settle(cancelled());
      bound.addEventListener("abort", onAbort, { once: true });
      void operation(bound).then(
        result => settle(bound.aborted ? cancelled() : current(desired) ? result : failure("target_changed")),
        () => settle(bound.aborted ? cancelled() : current(desired) ? failure("unavailable") : failure("target_changed")),
      );
    });
  }

  return {
    async listFolders(input, signal): Promise<StudioListFoldersResult> {
      const parsed = StudioListFoldersRequestSchema.safeParse(input);
      if (!parsed.success) return failure("invalid_request");
      const { path, includeHidden, cursor } = parsed.data;
      const query = new URLSearchParams({ view: "folders", computerId, path });
      if (includeHidden !== undefined) query.set("includeHidden", String(includeHidden));
      if (cursor) query.set("cursor", cursor);
      const route = `/api/files/list?${query}`;
      if (route.length > MAX_BOUND_PATH_LENGTH) return failure("invalid_path");
      return perform(parsed.data.computerId, signal, async (bound) => {
        const reply = await send(route, undefined, bound);
        if (reply.status === "error") return reply;
        return parseStudioListFoldersResult(parsed.data, reply.payload) ?? failure("target_changed");
      });
    },

    async mkdir(input, signal) {
      const parsed = StudioCreateFolderRequestSchema.safeParse(input);
      if (!parsed.success) return failure("invalid_request");
      const { path, name, requestId } = parsed.data;
      // The legacy empty-parent default writes under projects, not the browsed home.
      if (path === "") return failure("invalid_path");
      return perform(parsed.data.computerId, signal, async (bound) => {
        // A legacy gateway has no top-level name to create from this guarded envelope.
        const body = { mode: "studio-folder-browser", folder: { name, parent: path, clientRequestId: requestId } };
        const reply = await send("/api/projects/mkdir", body, bound);
        if (reply.status === "error") return reply;
        const result = pathSchema.safeParse(reply.payload);
        if (!result.success) return failure("unavailable");
        return parseStudioCreateFolderResult(parsed.data, { status: "ok", computerId, path: result.data.path }) ?? failure("target_changed");
      });
    },

    async openFolder(input, signal) {
      const parsed = locationSchema.safeParse(input);
      if (!parsed.success) return failure("invalid_request");
      const { path } = parsed.data;
      if (!path) return failure("invalid_path");
      return perform(parsed.data.computerId, signal, async (bound): Promise<GatewayFolderOpenResult> => {
        const reply = await send("/api/projects/folder-open", { path }, bound);
        if (reply.status === "error") return reply;
        const receipt = receiptSchema.safeParse(reply.payload);
        if (!receipt.success) return failure("unavailable");
        if (receipt.data.path !== path) return failure("target_changed");
        const { projectId, projectSlug } = receipt.data;
        const query = new URLSearchParams({ projectId });
        const location = await send(`/api/projects/${projectSlug}/files-location?${query}`, undefined, bound);
        if (location.status === "error") return location;
        const confirmed = pathSchema.safeParse(location.payload);
        if (!confirmed.success || confirmed.data.path !== path) return failure("target_changed");
        return { status: "ok", computerId, ...receipt.data };
      });
    },
  };
}
