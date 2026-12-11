import { readHostedLaunchRepo } from "@matrix-os/terminal-runtime";
import { createHash, randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { z } from "zod/v4";
import { ProjectFenceError } from "./collaboration/project-fence.js";
import { readBoundedJsonFileWithIdentity } from "./bounded-json-file.js";
import { canonicalProjectFolder } from "./project-folder-path.js";
import { createProjectRegistry, PROJECT_SLUG_REGEX } from "./project-registry.js";
import type { createProjectFolderLock, FolderIndex, FolderIndexEntry } from "./project-folder-lock.js";
import type { ProjectConfig } from "./project-manager.js";
import { atomicWriteJson, type OwnerScope } from "./state-ops.js";

export interface FolderInput {
  path: string;
  ownerScope: OwnerScope;
}

export type FolderProjectFailure = { ok: false; status: 400 | 409 | 503; error: { code: string; message: string } };
type FolderProjectLookup = { ok: true; project: ProjectConfig | null } | FolderProjectFailure;
type Folder = NonNullable<Awaited<ReturnType<typeof canonicalProjectFolder>>>;
const MAX_FOLDERS_PER_OWNER = 256;
const MAX_LEGACY_PROJECTS = 1000;
const FolderIndexWriteSchema = z.strictObject({
  slug: z.string().regex(PROJECT_SLUG_REGEX),
  pathKey: z.string().regex(/^[a-f0-9]{64}$/),
});
const conflict: FolderProjectFailure = { ok: false, status: 409, error: {
  code: "project_identity_conflict", message: "Folder project identity requires repair",
} };
const invalid: FolderProjectFailure = { ok: false, status: 400, error: {
  code: "invalid_project_path", message: "Project folder is invalid",
} };
const unavailable: FolderProjectFailure = { ok: false, status: 503, error: {
  code: "unavailable", message: "Folder metadata is unavailable",
} };

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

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
  hasDatabase(): boolean;
  lock: ReturnType<typeof createProjectFolderLock>;
  readProject(slug: string): Promise<ProjectConfig | null>;
  isManagedContainer(path: string): Promise<boolean>;
  folderProjectLimit?: number;
  now?: () => string;
}) {
  const registry = createProjectRegistry({ homePath: options.homePath });
  const limit = options.folderProjectLimit ?? MAX_FOLDERS_PER_OWNER;

  function owns(project: ProjectConfig, ownerScope: OwnerScope): boolean {
    return project.ownerScope.type === ownerScope.type && project.ownerScope.id === ownerScope.id
      && (project.folderRuntimeSlot === undefined || project.folderRuntimeSlot === options.runtimeSlot);
  }

  async function seed(ownerScope: OwnerScope): Promise<FolderIndexEntry[] | null> {
    const slugs = await registry.listSlugs();
    if (slugs.length > MAX_LEGACY_PROJECTS) return null;
    const entries: FolderIndexEntry[] = [];
    for (const slug of slugs) {
      const project = await options.readProject(slug);
      if (!project || !owns(project, ownerScope)) continue;
      const folder = await canonicalProjectFolder(options.homePath, project.localPath);
      if (folder) entries.push({ slug, pathKey: hash(folder.path), isFolder: project.kind === "folder" });
    }
    return entries;
  }

  function withIndex<T>(
    folder: Folder,
    ownerScope: OwnerScope,
    operation: (index: FolderIndex, remember: (slug: string) => Promise<void>) => Promise<T>,
  ) {
    const scope = hash(JSON.stringify([ownerScope.type, ownerScope.id, options.runtimeSlot, folder.home]));
    const journal = join(registry.root, ".folder-index-writes", `${scope}.json`);
    return options.lock(scope, () => seed(ownerScope), async index => {
      // The registry file can survive a failed SQL commit. Recover the one
      // prior write while holding the same owner claim before another can start.
      const prior = FolderIndexWriteSchema.safeParse((await readBoundedJsonFileWithIdentity(journal, 256))?.value);
      if (prior.success && !(await index.at(prior.data.pathKey)).includes(prior.data.slug)) {
        const project = await options.readProject(prior.data.slug);
        if (project && owns(project, ownerScope)) {
          const canonical = await canonicalProjectFolder(options.homePath, project.localPath);
          if (canonical && hash(canonical.path) === prior.data.pathKey) await index.store({
            slug: project.slug, pathKey: prior.data.pathKey, isFolder: project.kind === "folder",
          });
        }
      }
      return operation(index, slug => atomicWriteJson(journal, { slug, pathKey: hash(folder.path) }));
    });
  }

  async function lookup(folder: Folder, ownerScope: OwnerScope, slugs: readonly string[], index?: FolderIndex): Promise<FolderProjectLookup> {
    let match: ProjectConfig | null = null;
    for (const slug of slugs) {
      const project = await options.readProject(slug);
      if (!project || !owns(project, ownerScope)) {
        const tombstone = await registry.readTombstone<ProjectConfig>(slug);
        if (tombstone && owns(tombstone, ownerScope)) {
          const deleted = await canonicalProjectFolder(options.homePath, tombstone.localPath);
          if (deleted?.directory === folder.directory) return conflict;
        }
        await index?.forget(slug);
        continue;
      }
      const current = await canonicalProjectFolder(options.homePath, project.localPath);
      if (current?.directory !== folder.directory) continue;
      if (match || project.archivedAt || project.deletingAt) return conflict;
      match = project;
    }
    return { ok: true, project: match };
  }

  async function indexedLookup(folder: Folder, ownerScope: OwnerScope, index: FolderIndex): Promise<FolderProjectLookup> {
    const slugs = await index.at(hash(folder.path));
    const key = hash(JSON.stringify([ownerScope.type, ownerScope.id, options.runtimeSlot, folder.path]));
    const [top, managedSlug] = folder.path.split("/");
    // A managed scratch/clone can be created through the legacy APIs after
    // seeding. A deterministic folder slug can have survived a DB rollback.
    if (top === "projects" && managedSlug && PROJECT_SLUG_REGEX.test(managedSlug)) slugs.push(managedSlug);
    slugs.push(`folder-${key.slice(0, 40)}`);
    return lookup(folder, ownerScope, [...new Set(slugs)], index);
  }

  async function checkQuota(index: FolderIndex, ownerScope: OwnerScope): Promise<FolderProjectFailure | null> {
    const folders = await index.folders(limit);
    if (folders.length < limit) return null;
    // The registry can remove a project through its legacy recovery paths.
    // Reconcile that rare case at allocation pressure using the bounded index.
    let obsolete = 0;
    for (const slug of folders) {
      const project = await options.readProject(slug);
      if ((project && owns(project, ownerScope)) || await registry.hasTombstone(slug)) continue;
      await index.forget(slug);
      obsolete += 1;
    }
    if (obsolete > 0 && (await index.folders(limit)).length < limit) return null;
    return { ok: false, status: 409, error: {
      code: "folder_project_limit",
      message: `This computer already has ${limit} folder projects for this owner. Remove one before opening another as a project.`,
    } };
  }

  return {
    async findIndexedFolderProject(input: FolderInput): Promise<string | null | undefined> {
      // Undefined leaves the existing registry fallback for earlier/DB-less
      // callers. Null is an authoritative miss on the indexed computer.
      if (!options.hasDatabase()) return undefined;
      const folder = await canonicalProjectFolder(options.homePath, input.path, true);
      if (!folder) return undefined;
      if (!folder.path) return null;
      const parts = folder.path.split("/");
      const keys = parts.map((_part, index) => hash(parts.slice(0, index + 1).join("/")));
      const result = await withIndex(folder, input.ownerScope, async index => {
        for (const slug of await index.ancestors(keys)) {
          const project = await options.readProject(slug);
          if (!project || !owns(project, input.ownerScope)) continue;
          const root = await canonicalProjectFolder(options.homePath, project.localPath);
          if (root && (folder.directory === root.directory || folder.directory.startsWith(`${root.directory}${sep}`))) {
            return { id: project.id };
          }
        }
        return { id: null };
      });
      if (!result) throw new ProjectFenceError("unavailable");
      return result.id;
    },

    async readFolderMetadata(input: FolderInput & { includeLinkRepo?: boolean }) {
      const folder = await canonicalProjectFolder(options.homePath, input.path, true);
      if (!folder) return invalid;
      let found: FolderProjectLookup;
      if (options.hasDatabase()) {
        found = await withIndex(folder, input.ownerScope, index => indexedLookup(folder, input.ownerScope, index)) ?? unavailable;
      } else {
        const entries = await seed(input.ownerScope);
        if (!entries) return unavailable;
        const pathKey = hash(folder.path);
        found = await lookup(folder, input.ownerScope, entries.filter(entry => entry.pathKey === pathKey).map(entry => entry.slug));
      }
      if (!found.ok) return found;
      const git = folder.path !== "" && await hasGitMetadata(folder.directory);
      const tabs = ["files"];
      if (found.project) tabs.push("chats", "agents", "terminals", "board");
      if (git) tabs.push("source-control");
      return {
        ok: true as const, path: folder.path, hasMetadata: Boolean(found.project || git),
        projectId: found.project?.id ?? null, projectSlug: found.project?.slug ?? null, tabs,
        ...(input.includeLinkRepo ? {
          repoKey: await readHostedLaunchRepo(options.homePath, folder.directory, { requireCheckoutRoot: true }) ?? null,
        } : {}),
      };
    },

    async registerLegacyFolder<T extends { ok: boolean; project?: ProjectConfig }>(
      input: FolderInput & { slug: string }, create: () => Promise<T>,
    ) {
      const folder = await canonicalProjectFolder(options.homePath, input.path);
      if (!folder) return invalid;
      return await withIndex(folder, input.ownerScope, async (index, remember) => {
        const current = await canonicalProjectFolder(options.homePath, folder.path);
        if (!current || current.directory !== folder.directory) return invalid;
        const found = await indexedLookup(folder, input.ownerScope, index);
        if (!found.ok) return found;
        if (found.project && found.project.slug !== input.slug) return conflict;
        if (!found.project) {
          const quota = await checkQuota(index, input.ownerScope);
          if (quota) return quota;
          await remember(input.slug);
        }
        const result = await create();
        if (result.ok && result.project) await index.store({ slug: input.slug, pathKey: hash(folder.path), isFolder: true });
        return result;
      }) ?? unavailable;
    },

    async ensureFolderProject(input: FolderInput & { requireExactPath?: boolean; validateTarget?(): Promise<boolean> }) {
      const folder = await canonicalProjectFolder(options.homePath, input.path);
      if (!folder || folder.path === "projects" || folder.path === "worktrees" ||
          folder.path.startsWith("worktrees/") || await options.isManagedContainer(folder.directory)) return invalid;
      if (input.requireExactPath && folder.path !== input.path) return conflict;
      return await withIndex(folder, input.ownerScope, async (index, remember) => {
        const current = await canonicalProjectFolder(options.homePath, folder.path);
        if (!current || current.directory !== folder.directory) return invalid;
        const found = await indexedLookup(folder, input.ownerScope, index);
        if (!found.ok) return found;
        if (found.project) {
          if (input.validateTarget && !await input.validateTarget()) return conflict;
          await index.store({ slug: found.project.slug, pathKey: hash(folder.path), isFolder: found.project.kind === "folder" });
          return { ok: true as const, path: folder.path, project: found.project };
        }
        const quota = await checkQuota(index, input.ownerScope);
        if (quota) return quota;
        const key = hash(JSON.stringify([input.ownerScope.type, input.ownerScope.id, options.runtimeSlot, folder.path]));
        const slug = `folder-${key.slice(0, 40)}`;
        const timestamp = options.now?.() ?? new Date().toISOString();
        const project: ProjectConfig = {
          id: `proj_${randomUUID()}`, name: basename(folder.directory).slice(0, 200), slug, kind: "folder", folderRuntimeSlot: options.runtimeSlot,
          localPath: folder.directory, addedAt: timestamp, updatedAt: timestamp, ownerScope: input.ownerScope,
        };
        if (await registry.hasTombstone(slug)) return conflict;
        await remember(slug);
        if (input.validateTarget && !await input.validateTarget()) return conflict;
        if (!await registry.createConfig(slug, project)) return conflict;
        await index.store({ slug, pathKey: hash(folder.path), isFolder: true });
        return { ok: true as const, path: folder.path, project };
      }) ?? unavailable;
    },
  };
}

export type FindIndexedFolderProject = ReturnType<typeof createFolderProjectMetadata>["findIndexedFolderProject"];
export type ResolveFolderProject = ReturnType<typeof createFolderProjectMetadata>["ensureFolderProject"];
