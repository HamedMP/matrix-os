import { z } from "zod/v4";
import {
  StudioFolderBrowserErrorCodeSchema, StudioFolderPathSchema, StudioHostedProjectCheckoutResponseSchema,
  StudioListFoldersRequestSchema, StudioProjectCheckoutError, StudioProjectIdSchema,
  parseStudioListFoldersResult, studioHostedProjectCheckoutPath,
  type StudioFolderBrowserErrorCode, type StudioListFoldersRequest, type StudioListFoldersResult,
} from "@matrix-os/contracts/studio";
import type { ComputerBinding } from "@matrix-os/ui/computers";

const READ_TIMEOUT_MS = 10_000;
const MAX_REPLY_BYTES = 512 * 1024;
const FolderLocation = z.strictObject({ path: StudioFolderPathSchema });
const FolderOpenReceipt = FolderLocation.extend({ projectId: StudioProjectIdSchema, projectSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) });

async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Project response unavailable");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > MAX_REPLY_BYTES) {
        await reader.cancel();
        throw new Error("Project response too large");
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

function lifetimeFor(binding: ComputerBinding, signal: AbortSignal) {
  return AbortSignal.any([binding.signal, signal, AbortSignal.timeout(READ_TIMEOUT_MS)]);
}

function folderError(status: number): StudioFolderBrowserErrorCode {
  if (status === 401 || status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "target_changed";
  return "unavailable";
}

export async function listWebProjectFolders(binding: ComputerBinding, input: StudioListFoldersRequest, signal: AbortSignal): Promise<StudioListFoldersResult> {
  const request = StudioListFoldersRequestSchema.safeParse(input);
  if (!request.success) return { status: "error", code: "invalid_request" };
  const { computerId, path, cursor, includeHidden } = request.data;
  if (computerId !== binding.computerId || computerId !== `computer:${binding.target.runtimeSlot}`) return { status: "error", code: "target_changed" };
  const query = new URLSearchParams({ view: "folders", computerId, path });
  if (cursor) query.set("cursor", cursor);
  if (includeHidden !== undefined) query.set("includeHidden", String(includeHidden));
  const route = `/api/files/list?${query}`;
  if (route.length > 2_048) return { status: "error", code: "invalid_path" };
  const lifetime = lifetimeFor(binding, signal);
  try {
    lifetime.throwIfAborted();
    const response = await binding.request(route, { expectedTarget: true, signal: lifetime });
    const result = parseStudioListFoldersResult(request.data, await boundedJson(response, lifetime));
    lifetime.throwIfAborted();
    if (!response.ok) return result?.status === "error" ? result : { status: "error", code: folderError(response.status) };
    return result ?? { status: "error", code: "target_changed" };
  } catch (error: unknown) {
    if (signal.aborted || binding.signal.aborted) return { status: "error", code: "target_changed" };
    if (lifetime.aborted) return { status: "error", code: "timeout" };
    console.warn("[studio-projects] Folder list unavailable", error instanceof Error ? error.name : "UnknownError");
    return { status: "error", code: "unavailable" };
  }
}

export async function readWebHostedProject(binding: ComputerBinding, projectId: string, signal: AbortSignal, path?: string) {
  if (binding.computerId !== `computer:${binding.target.runtimeSlot}`) throw new StudioProjectCheckoutError("wrong_target");
  const lifetime = lifetimeFor(binding, signal);
  lifetime.throwIfAborted();
  const response = await binding.request(studioHostedProjectCheckoutPath(projectId), { expectedTarget: true, signal: lifetime });
  if (!response.ok) throw new StudioProjectCheckoutError(response.status === 404 ? "not_found" : response.status === 409 ? "wrong_target" : "unavailable");
  const project = StudioHostedProjectCheckoutResponseSchema.safeParse(await boundedJson(response, lifetime)).data?.project;
  lifetime.throwIfAborted();
  const checkout = project?.checkouts[0];
  if (project?.projectId !== projectId || checkout?.computerId !== binding.computerId || (path !== undefined && checkout.path !== path)) {
    throw new StudioProjectCheckoutError("wrong_target");
  }
  return project;
}

export async function openWebHostedProject(binding: ComputerBinding, path: string, signal: AbortSignal) {
  if (!path || !StudioFolderPathSchema.safeParse(path).success) return { status: "error" as const, code: "invalid_path" as const };
  const lifetime = lifetimeFor(binding, signal);
  lifetime.throwIfAborted();
  const response = await binding.request("/api/projects/folder-open", { method: "POST", body: { path }, expectedTarget: true, signal: lifetime });
  if (!response.ok) {
    const error = z.object({ error: z.object({ code: StudioFolderBrowserErrorCodeSchema }) }).safeParse(await boundedJson(response, lifetime));
    return { status: "error" as const, code: error.data?.error.code ?? folderError(response.status) };
  }
  const receipt = FolderOpenReceipt.safeParse(await boundedJson(response, lifetime)).data;
  lifetime.throwIfAborted();
  if (!receipt || receipt.path !== path) throw new StudioProjectCheckoutError("wrong_target");
  const location = await binding.request(`/api/projects/${receipt.projectSlug}/files-location?${new URLSearchParams({ projectId: receipt.projectId })}`,
    { expectedTarget: true, signal: lifetime });
  if (!location.ok) return { status: "error" as const, code: folderError(location.status) };
  if (FolderLocation.safeParse(await boundedJson(location, lifetime)).data?.path !== path) throw new StudioProjectCheckoutError("wrong_target");
  const project = await readWebHostedProject(binding, receipt.projectId, lifetime, path);
  lifetime.throwIfAborted();
  return { status: "ok" as const, project };
}
