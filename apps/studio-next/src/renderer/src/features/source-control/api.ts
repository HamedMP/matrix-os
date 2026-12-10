import type { MatrixClient } from "@matrix-os/client";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import { joinGatewayPath } from "@/platform/gateway-path";
import { computerBase } from "@/features/terminals/events";
import { statusLetter } from "./model";
import { COMMIT_MESSAGE_MAX, type FileDiff, type RepoRef, type RepoStatus, type SourceControlPort } from "./types";

/**
 * Gateway calls for source control, Tests & CI and review batches. Every call goes to the project's own
 * computer (joinGatewayPath), carries the bearer and a deadline, and is parsed with Zod. Errors carry a
 * kind and a status only; server text never reaches the UI.
 */
export type GatewayErrorKind = "missing" | "unreachable" | "conflict" | "invalid" | "auth" | "busy" | "failed";

/** Error codes the source-control routes answer with (`{ error: code }`); anything else is dropped. */
export const SOURCE_CONTROL_CODES = [
  "not_a_project", "not_a_repository", "nothing_to_commit", "identity_missing", "no_remote",
  "push_rejected", "pull_conflict", "busy", "unavailable", "invalid_request",
] as const;
export type SourceControlCode = (typeof SOURCE_CONTROL_CODES)[number];

export class GatewayError extends Error {
  constructor(readonly kind: GatewayErrorKind, readonly status: number, readonly code: SourceControlCode | null = null) {
    super(kind);
    this.name = "GatewayError";
  }
}

async function errorCode(response: Response): Promise<SourceControlCode | null> {
  try {
    const body = (await response.json()) as { error?: unknown };
    return typeof body?.error === "string" && (SOURCE_CONTROL_CODES as readonly string[]).includes(body.error) ? body.error as SourceControlCode : null;
  } catch (error: unknown) {
    // Not JSON (a plain 404 from a gateway without the route): no code.
    if (!(error instanceof SyntaxError)) console.warn("[source-control] error body unreadable", error instanceof Error ? error.name : "unknown");
    return null;
  }
}

function kindOf(status: number): GatewayErrorKind {
  if (status === 404 || status === 405 || status === 501) return "missing";
  if (status === 409 || status === 412) return "conflict";
  if (status === 400 || status === 422) return "invalid";
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "busy";
  return "failed";
}

export async function gatewayJson<S extends z.ZodType>(
  client: MatrixClient,
  computer: string,
  path: string,
  schema: S,
  init: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<z.output<S>> {
  let response: Response;
  const deadline = AbortSignal.timeout(init.timeoutMs ?? 10_000);
  try {
    const base = await computerBase(client, computer);
    const headers: Record<string, string> = { authorization: `Bearer ${await currentBearer()}` };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    response = await fetch(base ? joinGatewayPath(base, path) : path, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
    });
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === "AbortError" && init.signal?.aborted) throw error;
    console.warn("[source-control] request failed", path.split("?")[0], error instanceof Error ? error.name : "UnknownError");
    throw new GatewayError("unreachable", 0);
  }
  if (!response.ok) {
    const code = await errorCode(response);
    console.warn("[source-control]", init.method ?? "GET", path.split("?")[0], response.status, code ?? "");
    throw new GatewayError(kindOf(response.status), response.status, code);
  }
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    console.warn("[source-control] reply did not match", path.split("?")[0]);
    throw new GatewayError("failed", 502);
  }
  return parsed.data;
}

// ── projects ────────────────────────────────────────────────────────────────

const ProjectsSchema = z.object({
  projects: z.array(z.object({
    id: z.string().regex(/^proj_[A-Za-z0-9_-]{1,128}$/),
    name: z.string().max(128),
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    localPath: z.string().max(4096).optional(),
  }).passthrough()).max(500),
});

export async function listRepos(client: MatrixClient, computer: string, signal?: AbortSignal): Promise<RepoRef[]> {
  const result = await gatewayJson(client, computer, "/api/workspace/projects", ProjectsSchema, signal ? { signal } : {});
  return result.projects.map((project) => ({ computer, id: project.id, slug: project.slug, name: project.name || project.slug, path: project.localPath ?? "" }));
}

const MetadataSchema = z.object({
  isGitRepository: z.boolean(),
  branch: z.string().max(255).nullable(),
  clean: z.boolean().nullable(),
  ahead: z.number().int().min(0),
  behind: z.number().int().min(0),
  hasUpstream: z.boolean(),
}).passthrough();
export type RepoMetadata = z.infer<typeof MetadataSchema>;

/** Branch, ahead/behind and clean from `GET /api/projects/:slug/code-metadata` (every current gateway). */
export function repoMetadata(client: MatrixClient, repo: RepoRef, signal?: AbortSignal): Promise<RepoMetadata> {
  return gatewayJson(client, repo.computer, `/api/projects/${encodeURIComponent(repo.slug)}/code-metadata`, MetadataSchema, signal ? { signal } : {});
}

const PrsSchema = z.object({
  prs: z.array(z.object({
    number: z.number().int().min(1),
    title: z.string().max(512),
    headRefName: z.string().max(255).optional(),
    state: z.string().max(32).optional(),
    url: z.string().max(2048).optional(),
    isDraft: z.boolean().optional(),
  }).passthrough()).max(500),
});

/** The open PR whose head is `branch` (`GET /api/projects/:slug/prs`, gh pr list). */
export async function pullRequestFor(client: MatrixClient, repo: RepoRef, branch: string, signal?: AbortSignal) {
  const result = await gatewayJson(client, repo.computer, `/api/projects/${encodeURIComponent(repo.slug)}/prs`, PrsSchema, { timeoutMs: 15_000, ...(signal ? { signal } : {}) });
  const pr = result.prs.find((candidate) => candidate.headRefName === branch && (candidate.state ?? "OPEN").toUpperCase() === "OPEN");
  return pr ? { number: pr.number, title: pr.title, ...(pr.url ? { url: pr.url } : {}), ...(pr.isDraft !== undefined ? { draft: pr.isDraft } : {}) } : null;
}

// ── source control (`/api/studio/source-control/*`, fid-files-office on fidelity) ─────────────────

// Mirrors `@matrix-os/contracts/studio` source-control (fidelity ab094d87b4 + 6169997fda), not yet synced
// into this branch's contracts. A project is named by slug.
const Count = z.number().int().min(0).max(10_000_000);
const RepoPathSchema = z.string().min(1).max(1024).refine((value) => !value.startsWith("/") && !value.includes("\0"));

const StatusSchema = z.object({
  branch: z.string().min(1).max(255),
  base: z.string().min(1).max(255).nullable(),
  ahead: Count,
  behind: Count,
  files: z.array(z.object({ path: RepoPathSchema, status: z.string().min(1).max(4), additions: Count, deletions: Count })).max(500),
  truncated: z.boolean(),
  hasRemote: z.boolean(),
});

export function toRepoStatus(raw: z.output<typeof StatusSchema>): RepoStatus {
  return {
    branch: raw.branch,
    base: raw.base,
    ahead: raw.ahead,
    behind: raw.behind,
    files: raw.files.map((file) => ({ path: file.path, status: statusLetter(file.status), additions: file.additions, deletions: file.deletions })),
    truncated: raw.truncated,
    hasRemote: raw.hasRemote,
    pullRequest: null,
  };
}

const DiffSchema = z.object({
  path: RepoPathSchema,
  hunks: z.array(z.object({
    header: z.string().max(2000),
    lines: z.array(z.object({ kind: z.enum(["context", "add", "del"]), oldLine: z.number().int().min(1).nullable(), newLine: z.number().int().min(1).nullable(), text: z.string().max(2000) })).max(5000),
  })).max(1000),
  truncated: z.boolean(),
});

export function toFileDiff(raw: z.output<typeof DiffSchema>): FileDiff {
  return { path: raw.path, hunks: raw.hunks, ...(raw.truncated ? { truncated: true } : {}) };
}

const CommitSchema = z.object({ commitId: z.string().regex(/^[0-9a-f]{7,64}$/) });
const OkSchema = z.object({ ok: z.literal(true) });

/** The real port: `/api/studio/source-control/{status,diff,commit,push,pull}` on the project's computer. */
export function gatewayPort(client: MatrixClient, repo: RepoRef): SourceControlPort {
  const query = (extra: Record<string, string> = {}) => new URLSearchParams({ slug: repo.slug, ...extra }).toString();
  return {
    async status(signal) {
      return toRepoStatus(await gatewayJson(client, repo.computer, `/api/studio/source-control/status?${query()}`, StatusSchema, signal ? { signal } : {}));
    },
    async diff(path, signal) {
      return toFileDiff(await gatewayJson(client, repo.computer, `/api/studio/source-control/diff?${query({ path })}`, DiffSchema, { timeoutMs: 15_000, ...(signal ? { signal } : {}) }));
    },
    async commit(message, paths) {
      const trimmed = message.trim();
      if (!trimmed || trimmed.length > COMMIT_MESSAGE_MAX) throw new GatewayError("invalid", 400, "invalid_request");
      const result = await gatewayJson(client, repo.computer, "/api/studio/source-control/commit", CommitSchema, {
        method: "POST", timeoutMs: 30_000, body: { slug: repo.slug, message: trimmed, ...(paths?.length ? { paths: [...paths] } : {}) },
      });
      return { commitId: result.commitId };
    },
    async push() {
      await gatewayJson(client, repo.computer, "/api/studio/source-control/push", OkSchema, { method: "POST", timeoutMs: 60_000, body: { slug: repo.slug } });
    },
    async pull() {
      await gatewayJson(client, repo.computer, "/api/studio/source-control/pull", OkSchema, { method: "POST", timeoutMs: 60_000, body: { slug: repo.slug } });
    },
  };
}
