/**
 * Gateway calls behind Studio Source control (Figma 3h.1 / 83.7): one project's git work tree,
 * `/api/studio/source-control/*`. Views get these through `@matrix-os/client` (spec 2773): the host passes its
 * authenticated request; results are raw JSON that the view adapter validates against the contracts.
 */
import type { StudioRequest } from "./schedule-gateways.js";

const READ_TIMEOUT_MS = 15_000;
const FOLDER_TARGET_TIMEOUT_MS = 10_000;
/** The gateway lets a commit run the repo's hooks for 120 s; push and pull talk to the remote. */
const WRITE_TIMEOUT_MS = 130_000;
/** A one-shot commit message draft on the owner's default AI route. */
const DRAFT_TIMEOUT_MS = 90_000;

/** A gateway answer other than 2xx: its status and, when it sent one, its short error code (never other text). */
export class StudioSourceControlGatewayError extends Error {
  constructor(readonly status: number, readonly code: string | null) {
    super(code ?? `gateway_${status}`);
    this.name = "StudioSourceControlGatewayError";
  }
}

const ERROR_CODE = /^[a-z_]{1,64}$/;

/** A project named by its folder path (the right panel) or slug. */
export type StudioSourceControlProject = { project: string } | { slug: string };

export function createStudioSourceControlGateway(request: StudioRequest) {
  async function call(path: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await request(path, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) {
      let code: string | null = null;
      try {
        const body = await response.json() as { error?: string | { code?: unknown } } | null;
        const error = body?.error;
        const detail = typeof error === "object" && error ? error.code : error;
        if (typeof detail === "string" && ERROR_CODE.test(detail)) code = detail;
      } catch (error: unknown) {
        console.warn("[source-control] error answer unreadable", error instanceof Error ? error.name : typeof error);
      }
      throw new StudioSourceControlGatewayError(response.status, code);
    }
    return response.json();
  }
  const query = (project: StudioSourceControlProject, extra: Record<string, string> = {}) => new URLSearchParams({ ...project, ...extra }).toString();
  const post = (action: string, body: Record<string, unknown>) => call(`/api/studio/source-control/${action}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }, WRITE_TIMEOUT_MS);
  return {
    folderTarget: (path: string, signal: AbortSignal) => call("/api/projects/folder-target", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }),
    }, FOLDER_TARGET_TIMEOUT_MS, signal),
    status: (project: StudioSourceControlProject) => call(`/api/studio/source-control/status?${query(project)}`, {}, READ_TIMEOUT_MS),
    diff: (project: StudioSourceControlProject, path: string) => call(`/api/studio/source-control/diff?${query(project, { path })}`, {}, READ_TIMEOUT_MS),
    commit: (project: StudioSourceControlProject, message: string, paths?: readonly string[]) =>
      post("commit", { ...project, message, ...(paths ? { paths: [...paths] } : {}) }),
    push: (project: StudioSourceControlProject) => post("push", { ...project }),
    pull: (project: StudioSourceControlProject) => post("pull", { ...project }),
    pullRequest: (project: StudioSourceControlProject) => call(`/api/studio/source-control/pull-request?${query(project)}`, {}, READ_TIMEOUT_MS),
    createPullRequest: (project: StudioSourceControlProject) => post("pull-request", { ...project }),
    /** Who would draft a commit message here: { ready, label }. */
    draftAgent: (project: StudioSourceControlProject) => call(`/api/studio/source-control/commit-message/agent?${query(project)}`, {}, READ_TIMEOUT_MS),
    /** 3h.1 "Ask claude to write the message" for these paths (all when unnamed); `signal` stops the draft. */
    commitMessage: (project: StudioSourceControlProject, paths?: readonly string[], signal?: AbortSignal) => call("/api/studio/source-control/commit-message", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...project, ...(paths ? { paths: [...paths] } : {}) }),
    }, DRAFT_TIMEOUT_MS, signal),
    /** The Review shelf's `pr` fact: each absolute folder's branch and PR (read-only; a POST for the batch). */
    prFacts: (folders: readonly string[]) => call("/api/studio/source-control/pr-facts", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folders: [...folders] }),
    }, READ_TIMEOUT_MS),
  };
}
export type StudioSourceControlGateway = ReturnType<typeof createStudioSourceControlGateway>;
