import { mkdir, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { Kysely } from "kysely";
import { PublicCertificateSchema } from "@matrix-os/contracts/academy";
import { createProjectRegistry } from "../project-registry.js";
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { createWorktreeManager } from "../worktree-manager.js";
import { createAcademyCertificates, type CertificatePublisher } from "./certificates.js";
import { bootstrapAcademyDatabase, type AcademyDatabase } from "./database.js";
import { scanHistorySources } from "./history.js";
import { registerAcademyOperations, type AcademyServices } from "./operations.js";
import { createAcademyRuns } from "./runs.js";
import { createAcademyCore, type AcademyProject, type AcademyWorkspace } from "./service.js";

export const ACADEMY_SWEEP_INTERVAL_MS = 60 * 60_000;
const PLATFORM_TIMEOUT_MS = 10_000;
const MAX_LISTED_PROJECTS = 50;

/** Exercises run in a managed worktree of a registered project, or a fresh folder under `~/academy/sample`. */
export function createAcademyWorkspace(homePath: string): AcademyWorkspace {
  const worktrees = createWorktreeManager({ homePath });
  const registry = createProjectRegistry({ homePath });
  const sampleRoot = resolve(homePath, "academy", "sample");
  return {
    async listProjects(): Promise<AcademyProject[]> {
      const slugs = (await registry.listSlugs()).slice(0, MAX_LISTED_PROJECTS);
      return slugs.map((slug) => ({ slug, name: slug, branch: "main" }));
    },
    async create({ projectSlug, branch, runId }) {
      if (projectSlug === null) {
        const path = join(sampleRoot, runId);
        await mkdir(path, { recursive: true });
        return { worktreeId: null, path };
      }
      const result = await worktrees.createWorktree({ projectSlug, branch, createBranch: true });
      if (!result.ok) throw new Error(`worktree ${result.error.code}`);
      return { worktreeId: result.worktree.id, path: result.worktree.path };
    },
    async remove({ projectSlug, worktreeId, path }) {
      if (projectSlug && worktreeId) {
        const result = await worktrees.deleteWorktree({ projectSlug, worktreeId, confirmDirtyDelete: true });
        if (!result.ok) throw new Error(`worktree ${result.error.code}`);
        return;
      }
      // Sample folders only, and only inside the sample root (never follow a path out of it).
      const target = resolve(path);
      const rel = relative(sampleRoot, target);
      if (!path || rel === "" || rel.startsWith("..") || rel.includes("/")) return;
      let real: string;
      try {
        real = await realpath(target);
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      if (real !== target) return;
      await rm(target, { recursive: true, force: true });
    },
  };
}

/** The platform's public `/cert/<slug>` page, through this computer's runtime token. Absent config means no publishing. */
export function loadCertificatePublisher(env: Readonly<Record<string, string | undefined>>, fetchImpl: typeof fetch = fetch): CertificatePublisher | null {
  const origin = env.PLATFORM_INTERNAL_URL;
  const handle = env.MATRIX_HANDLE;
  const token = env.MATRIX_GROWTH_RUNTIME_TOKEN ?? env.MATRIX_FUNDED_AI_RUNTIME_TOKEN;
  if (!origin || !handle || !token || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(handle) || !/^[A-Za-z0-9._~-]{16,512}$/.test(token)) return null;
  let base: URL;
  try {
    base = new URL(`/internal/academy/runtimes/${encodeURIComponent(handle)}/certificates/`, origin);
  } catch (error: unknown) {
    console.warn("[academy] invalid platform origin:", error instanceof Error ? error.name : "unknown_error");
    return null;
  }
  // The platform's public API origin serves the verify page (packages/platform/src/academy/certificate-routes.ts).
  const publicOrigin = env.MATRIX_ACADEMY_VERIFY_ORIGIN?.startsWith("https://") ? env.MATRIX_ACADEMY_VERIFY_ORIGIN.replace(/\/+$/, "") : "https://api.matrix-os.com";
  const send = async (method: "PUT" | "DELETE", slug: string, body?: unknown) => {
    const response = await fetchImpl(new URL(encodeURIComponent(slug), base), {
      method, headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(PLATFORM_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (!response.ok && !(method === "DELETE" && response.status === 404)) throw new Error(`platform ${response.status}`);
  };
  return {
    publish: (slug, certificate) => send("PUT", slug, PublicCertificateSchema.parse(certificate)),
    revoke: (slug) => send("DELETE", slug),
    verifyUrl: (slug) => `${publicOrigin}/public/academy/certificates/${encodeURIComponent(slug)}`,
  };
}

/**
 * WS-18 Academy gateway module: owner tables first (fallible), then the `academy.*` operations, then the
 * hourly sweep of exercises nobody kept. Without an owner database every operation answers `unavailable`.
 */
export async function startAcademyStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const db = (ctx.ownerKysely ?? ctx.kysely) as Kysely<AcademyDatabase> | null;
  const owners = [...new Set(ctx.ownerIds.map((id) => id.trim()).filter(Boolean))];
  let services: AcademyServices | null = null;
  if (db && owners.length === 1) {
    await bootstrapAcademyDatabase(db);
    const ownerId = owners[0]!;
    const workspace = createAcademyWorkspace(ctx.homePath);
    const defaultComputerName = ctx.env.MATRIX_PROFILE === "local" ? "This computer" : "Main computer";
    const computerName = ctx.env.MATRIX_COMPUTER_NAME?.trim().slice(0, 64) || defaultComputerName;
    const core = createAcademyCore({ db, ownerId, computerId: ctx.handle ?? "local", computerName, workspace, scanHistory: () => scanHistorySources(homedir()) });
    const certificates = createAcademyCertificates({
      db, ownerId, holderName: ctx.env.MATRIX_OWNER_NAME?.trim().slice(0, 80) || ctx.handle || "Matrix learner", publisher: loadCertificatePublisher(ctx.env),
    });
    const runs = createAcademyRuns({ db, ownerId, core, workspace, issueCertificate: (trx, trackId) => certificates.issue(trx, trackId) });
    services = { core, runs, certificates };
  }
  registerAcademyOperations({ services: async () => services, ownerIds: ctx.ownerIds });
  const timer = services ? setInterval(() => {
    void services!.runs.sweep().catch((error: unknown) => {
      console.warn("[academy] sweep failed:", error instanceof Error ? error.name : "unknown_error");
    });
  }, ACADEMY_SWEEP_INTERVAL_MS) : null;
  timer?.unref?.();
  return { close: () => { if (timer) clearInterval(timer); } };
}
