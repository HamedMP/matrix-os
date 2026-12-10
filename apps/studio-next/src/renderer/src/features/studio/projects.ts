import type { MatrixClient } from "@matrix-os/client";
import { joinGatewayPath } from "@/platform/gateway-path";
import { useEffect } from "react";
import { z } from "zod/v4";
import { create } from "zustand";
import { currentBearer, useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import type { ShellContext } from "@/platform/feature";
import { computerBase } from "@/features/terminals/events";

/**
 * Each computer's projects (gateway `GET /api/workspace/projects`), for the sidebar's
 * computer › project groups and the launch picker; and "Add project" (`POST /api/projects`).
 * Errors never carry server text to the UI.
 */

const TIMEOUT_MS = 10_000;
const REFRESH_MS = 60_000;
const MAX_PROJECTS = 500;

const ProjectSchema = z.object({
  id: z.string().regex(/^proj_[A-Za-z0-9_-]{1,128}$/),
  name: z.string().max(128),
  slug: z.string().max(63),
  localPath: z.string().max(4096).optional(),
});
const ListSchema = z.object({ projects: z.array(ProjectSchema.passthrough()).max(MAX_PROJECTS) });

export interface StudioProject {
  /** Gateway project id (`proj_…`): the terminal workspace's projectId. */
  id: string;
  name: string;
  slug: string;
  /** Folder under the computer's home, for new terminals ("projects/kiki/repo"). */
  cwd: string;
  /** Current git branch, when the project is a repository ("main"). */
  branch?: string;
  /** Commits the branch is ahead of / behind its upstream (source-control status). */
  ahead?: number;
  behind?: number;
}

/** "projects/kiki/repo" from the gateway's absolute path; falls back to projects/<slug>. */
export function projectCwd(localPath: string | undefined, slug: string): string {
  const at = localPath?.lastIndexOf("/projects/") ?? -1;
  if (localPath && at >= 0) return localPath.slice(at + 1);
  return `projects/${slug}`;
}

async function call(base: string, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${await currentBearer()}`);
  if (init.body) headers.set("content-type", "application/json");
  const response = await fetch(base ? joinGatewayPath(base, path) : path, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) {
    console.warn("[studio] projects", init.method ?? "GET", path.split("?")[0], response.status);
    throw new ProjectError(response.status === 409 ? "exists" : response.status === 400 ? "invalid" : response.status === 429 ? "busy" : "failed");
  }
  return response;
}

export class ProjectError extends Error {
  constructor(readonly code: "exists" | "invalid" | "busy" | "failed") { super(code); }
}

export async function listProjects(base: string): Promise<StudioProject[]> {
  const response = await call(base, "/api/workspace/projects");
  return ListSchema.parse(await response.json()).projects.map((project) => ({
    id: project.id, name: project.name || project.slug, slug: project.slug, cwd: projectCwd(project.localPath, project.slug),
  }));
}

export type NewProject = { mode: "github"; url: string } | { mode: "scratch"; name: string };

/** Creates (or clones) a project on a computer. Idempotent per request id. */
export async function createProject(client: MatrixClient, computer: string, input: NewProject, requestId: string): Promise<StudioProject> {
  const base = await computerBase(client, computer);
  const body = input.mode === "github" ? { mode: "github", url: input.url, clientRequestId: requestId } : { mode: "scratch", name: input.name, clientRequestId: requestId };
  const response = await call(base, "/api/projects", { method: "POST", body: JSON.stringify(body) });
  const project = z.object({ project: ProjectSchema.passthrough() }).parse(await response.json()).project;
  return { id: project.id, name: project.name || project.slug, slug: project.slug, cwd: projectCwd(project.localPath, project.slug) };
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

async function lifecycle(client: MatrixClient, computer: string, slug: string, type: "archive" | "restore"): Promise<void> {
  if (!SLUG.test(slug)) throw new ProjectError("invalid");
  await call(await computerBase(client, computer), `/api/projects/${slug}/actions`, { method: "POST", body: JSON.stringify({ type }) });
  await useProjectsStore.getState().refresh(client, computer);
}

/** Archive (L10.3): the project leaves the sidebar; Undo restores it. Running sessions keep running. */
export async function archiveProject(client: MatrixClient, computer: string, project: { slug: string; name: string }, ctx: Pick<ShellContext, "notify">): Promise<void> {
  try {
    await lifecycle(client, computer, project.slug, "archive");
    ctx.notify({
      id: `project-archived-${project.slug}`, tone: "info", title: `${project.name} archived`,
      action: { label: "Undo", run: () => { void lifecycle(client, computer, project.slug, "restore").catch((error: unknown) => {
        console.warn("[studio] project restore failed", error instanceof Error ? error.message : "unknown");
        ctx.notify({ id: "project-restore-failed", tone: "error", title: "Couldn't restore the project", body: "Try again in a moment." });
      }); } },
    });
  } catch (error: unknown) {
    console.warn("[studio] project archive failed", error instanceof Error ? error.message : "unknown");
    ctx.notify({ id: "project-archive-failed", tone: "error", title: "Couldn't archive the project", body: "It may still have running sessions." });
  }
}

const BRANCH_LOOKUPS = 12;
const BRANCH_TIMEOUT_MS = 5_000;
const BranchSchema = z.object({
  branch: z.string().max(255).nullable(),
  ahead: z.number().int().min(0).max(1_000_000).optional(),
  behind: z.number().int().min(0).max(1_000_000).optional(),
});
type BranchState = { branch: string; ahead?: number; behind?: number };

const NOT_A_REPO_TTL_MS = 15 * 60_000;
const MAX_NOT_A_REPO = 500;

/**
 * Projects whose folder isn't a git repository (the status route answers 409 `not_a_repository`).
 * Remembered for 15 minutes so the sidebar's refresh (mount, focus, every minute) doesn't ask again
 * and log a 409 each time. Bounded: oldest entries go first past 500.
 */
export function createNotARepoCache(now: () => number = Date.now, ttlMs = NOT_A_REPO_TTL_MS, max = MAX_NOT_A_REPO) {
  const seen = new Map<string, number>();
  return {
    has(key: string): boolean {
      const at = seen.get(key);
      if (at === undefined) return false;
      if (now() - at < ttlMs) return true;
      seen.delete(key);
      return false;
    },
    add(key: string): void {
      seen.delete(key);
      seen.set(key, now());
      while (seen.size > max) {
        const oldest = seen.keys().next().value;
        if (oldest === undefined) break;
        seen.delete(oldest);
      }
    },
    get size(): number { return seen.size; },
  };
}

const notARepo = createNotARepoCache();
const StatusErrorSchema = z.object({ error: z.string().max(64) });

async function isNotARepository(response: Response): Promise<boolean> {
  try {
    const parsed = StatusErrorSchema.safeParse(await response.json());
    return parsed.success && parsed.data.error === "not_a_repository";
  } catch (error: unknown) {
    console.warn("[studio] project status body unreadable", error instanceof Error ? error.name : "unknown");
    return false;
  }
}

/**
 * Each project's current branch (the "main" beside a project row, Figma 3b.1), from the computer's
 * source-control status. Bounded: the first 12 projects, 5 s each; a project that isn't a git
 * repository, or doesn't answer, simply shows no branch (and a non-repository isn't asked again for a while).
 */
async function withBranches(base: string, projects: StudioProject[]): Promise<StudioProject[]> {
  const token = await currentBearer();
  const branches = await Promise.all(projects.slice(0, BRANCH_LOOKUPS).map(async (project): Promise<BranchState | null> => {
    if (!SLUG.test(project.slug)) return null;
    const cacheKey = `${base}|${project.slug}`;
    if (notARepo.has(cacheKey)) return null;
    const path = `/api/studio/source-control/status?slug=${encodeURIComponent(project.slug)}`;
    try {
      const response = await fetch(base ? joinGatewayPath(base, path) : path, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(BRANCH_TIMEOUT_MS) });
      if (response.status === 409 && await isNotARepository(response)) notARepo.add(cacheKey);
      if (!response.ok) return null;
      const status = BranchSchema.parse(await response.json());
      if (!status.branch) return null;
      return { branch: status.branch, ...(status.ahead !== undefined ? { ahead: status.ahead } : {}), ...(status.behind !== undefined ? { behind: status.behind } : {}) };
    } catch (error: unknown) {
      console.warn("[studio] project branch unavailable", project.slug, error instanceof Error ? error.name : "unknown");
      return null;
    }
  }));
  // Ahead/behind feed the sidebar's ↓/↑ (95.2); the branch the old tree's meta.
  return projects.map((project, index) => (branches[index] ? { ...project, ...branches[index]! } : project));
}

interface ProjectsState {
  byComputer: Record<string, StudioProject[]>;
  refresh(client: MatrixClient, computer: string): Promise<void>;
}

const inflight = new Map<string, Promise<void>>();

export const useProjectsStore = create<ProjectsState>((set, get) => ({
  byComputer: {},
  refresh(client, computer) {
    let pending = inflight.get(computer);
    if (pending) return pending;
    pending = (async () => {
      try {
        const base = await computerBase(client, computer);
        const projects = await withBranches(base, await listProjects(base));
        const before = get().byComputer[computer];
        if (JSON.stringify(before) !== JSON.stringify(projects)) set({ byComputer: { ...get().byComputer, [computer]: projects } });
      } catch (error: unknown) {
        console.warn("[studio] projects unavailable", computer, error instanceof Error ? error.message : "unknown");
      } finally {
        inflight.delete(computer);
      }
    })();
    inflight.set(computer, pending);
    return pending;
  },
}));

/** Keeps the projects of these computers fresh (mount, focus, every minute). */
export function useFollowProjects(slots: readonly string[]): void {
  const client = useClient();
  const key = fixtureActive("figma") ? "" : slots.join(",");
  useEffect(() => {
    if (!key) return;
    const refresh = () => { for (const slot of key.split(",")) void useProjectsStore.getState().refresh(client, slot); };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [client, key]);
}
