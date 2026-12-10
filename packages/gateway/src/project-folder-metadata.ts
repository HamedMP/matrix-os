import { createHash, randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { canonicalProjectFolder } from "./project-folder-path.js";
import { createProjectRegistry } from "./project-registry.js";
import type { createProjectFolderLock } from "./project-folder-lock.js";
import type { ProjectConfig } from "./project-manager.js";
import type { OwnerScope } from "./state-ops.js";

export interface FolderInput {
  path: string;
  ownerScope: OwnerScope;
}

export type FolderProjectFailure = { ok: false; status: 400 | 409 | 503; error: { code: string; message: string } };
type FolderProjectLookup = { ok: true; project: ProjectConfig | null } | FolderProjectFailure;
const conflict: FolderProjectFailure = { ok: false, status: 409, error: {
  code: "project_identity_conflict", message: "Folder project identity requires repair",
} };
const invalid: FolderProjectFailure = { ok: false, status: 400, error: {
  code: "invalid_project_path", message: "Project folder is invalid",
} };
const unavailable: FolderProjectFailure = { ok: false, status: 503, error: {
  code: "unavailable", message: "Folder metadata is unavailable",
} };

async function hasGitMetadata(folder: string): Promise<boolean> {
  try {
    const metadata = await lstat(join(folder, ".git"));
    return metadata.isDirectory() || metadata.isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function createFolderProjectMetadata(options: {
  homePath: string;
  runtimeSlot: string;
  lock: ReturnType<typeof createProjectFolderLock>;
  readProject(slug: string): Promise<ProjectConfig | null>;
  isManagedContainer(path: string): Promise<boolean>;
  now?: () => string;
}) {
  const registry = createProjectRegistry({ homePath: options.homePath });

  async function lookup(directory: string, ownerScope: OwnerScope): Promise<FolderProjectLookup> {
    const slugs = await registry.listSlugs();
    if (slugs.length > 1000) return unavailable;
    let match: ProjectConfig | null = null;
    for (const slug of slugs) {
      const project = await options.readProject(slug);
      if (!project || (project.folderRuntimeSlot && project.folderRuntimeSlot !== options.runtimeSlot) || project.ownerScope.type !== ownerScope.type || project.ownerScope.id !== ownerScope.id) continue;
      const canonical = await realpath(project.localPath).catch((error: unknown) => {
        if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
        throw error;
      });
      if (canonical !== directory) continue;
      if (match || project.archivedAt || project.deletingAt) return conflict;
      match = project;
    }
    return { ok: true, project: match };
  }

  async function withFolderClaim<T>(
    folder: NonNullable<Awaited<ReturnType<typeof canonicalProjectFolder>>>,
    ownerScope: OwnerScope,
    operation: (existing: ProjectConfig | null, key: string) => Promise<T>,
  ): Promise<T | FolderProjectFailure> {
    const key = createHash("sha256")
      .update(JSON.stringify([ownerScope.type, ownerScope.id, options.runtimeSlot, folder.path])).digest("hex");
    return await options.lock(key, async () => {
      const current = await canonicalProjectFolder(options.homePath, folder.path);
      if (!current || current.directory !== folder.directory) return invalid;
      const found = await lookup(folder.directory, ownerScope);
      return found.ok ? operation(found.project, key) : found;
    }) ?? unavailable;
  }

  return {
    async readFolderMetadata(input: FolderInput) {
      const folder = await canonicalProjectFolder(options.homePath, input.path, true);
      if (!folder) return invalid;
      const found = await lookup(folder.directory, input.ownerScope);
      if (!found.ok) return found;
      const git = folder.path !== "" && await hasGitMetadata(folder.directory);
      const tabs = ["files"];
      if (found.project) tabs.push("chats", "agents", "terminals", "board");
      if (git) tabs.push("source-control");
      return {
        ok: true as const, path: folder.path, hasMetadata: Boolean(found.project || git),
        projectId: found.project?.id ?? null, projectSlug: found.project?.slug ?? null, tabs,
      };
    },

    async registerLegacyFolder<T>(input: FolderInput & { slug: string }, create: () => Promise<T>) {
      const folder = await canonicalProjectFolder(options.homePath, input.path);
      if (!folder) return invalid;
      return withFolderClaim(folder, input.ownerScope, async existing =>
        existing && existing.slug !== input.slug ? conflict : create()
      );
    },

    async ensureFolderProject(input: FolderInput) {
      const folder = await canonicalProjectFolder(options.homePath, input.path);
      if (!folder || folder.path === "projects" || folder.path === "worktrees" ||
          folder.path.startsWith("worktrees/") || await options.isManagedContainer(folder.directory)) return invalid;
      return withFolderClaim(folder, input.ownerScope, async (existing, key) => {
        if (existing) return { ok: true as const, path: folder.path, project: existing };
        const slug = `folder-${key.slice(0, 40)}`;
        const timestamp = options.now?.() ?? new Date().toISOString();
        const project: ProjectConfig = {
          id: `proj_${randomUUID()}`, name: basename(folder.directory).slice(0, 200), slug, kind: "folder", folderRuntimeSlot: options.runtimeSlot,
          localPath: folder.directory, addedAt: timestamp, updatedAt: timestamp, ownerScope: input.ownerScope,
        };
        if (await registry.hasTombstone(slug) || !await registry.createConfig(slug, project)) return conflict;
        return { ok: true as const, path: folder.path, project };
      });
    },
  };
}

export type ResolveFolderProject = ReturnType<typeof createFolderProjectMetadata>["ensureFolderProject"];
