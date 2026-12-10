import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ResolveFolderProject } from "../project-folder-metadata.js";
import { ProjectFenceError } from "../collaboration/project-fence.js";
import { createProjectRegistry, PROJECT_SLUG_REGEX } from "../project-registry.js";
import { TerminalAgentVerbError } from "./verbs.js";

/** Registered projects scanned for one that owns a folder; past this the launch is refused, never left unfenced. */
const MAX_PROJECTS_SCANNED = 1_000;

/** The project registry, as far as launches need it. */
export interface LaunchProjectLookup {
  bySlug(slug: string): Promise<{ id: string; localPath: string } | null>;
  slugs(): Promise<string[]>;
}

export interface LaunchProjects {
  /** The id the project fence knows a project by, from its slug or that id itself. */
  byRef(project: string): Promise<string>;
  /** The project that owns a folder: its checkout, one of its managed worktrees, or a folder project's root. */
  ofPath(path: string): Promise<string | undefined>;
  /**
   * The project a launch runs in: the one it names, or else the one that owns its folder.
   * Naming one project while the folder belongs to another is refused.
   */
  forLaunch(project: string | undefined, cwd: string, registerFolder?: boolean): Promise<string | undefined>;
}

export function registryLaunchProjectLookup(homePath: string, runtimeSlot = "primary"): LaunchProjectLookup {
  const registry = createProjectRegistry({ homePath });
  return {
    bySlug: async (slug) => {
      const record = await registry.readConfig(slug);
      return record && (record.folderRuntimeSlot === undefined || record.folderRuntimeSlot === runtimeSlot)
        ? { id: record.id, localPath: record.localPath } : null;
    },
    slugs: () => registry.listSlugs(),
  };
}

function within(base: string, target: string): string | null {
  const rel = relative(base, target);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
}

async function realOrSame(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return path;
    throw error;
  }
}

/**
 * Resolves the authoritative project of a launch, so the execution fence does not depend on
 * the caller naming it: a folder inside `projects/<slug>/`, a managed worktree under
 * `worktrees/<slug>/` and a folder project's own root all belong to that project.
 */
export function createLaunchProjects(options: {
  homePath: string;
  lookup?: LaunchProjectLookup;
  runtimeSlot?: string;
  findIndexedProject?(path: string): Promise<string | null | undefined>;
  ensureFolder?(path: string): ReturnType<ResolveFolderProject>;
}): LaunchProjects {
  const home = resolve(options.homePath);
  const lookup = options.lookup ?? registryLaunchProjectLookup(home, options.runtimeSlot);

  async function byRef(project: string): Promise<string> {
    if (!PROJECT_SLUG_REGEX.test(project)) return project;
    return (await lookup.bySlug(project))?.id ?? project;
  }

  async function ofPath(path: string): Promise<string | undefined> {
    const lexical = resolve(home, path);
    // The folder as named and where it really is: a link into a project is that project's folder.
    const targets = [...new Set([await realOrSame(lexical), lexical])];
    const homes = [...new Set([await realOrSame(home), home])];
    for (const target of targets) {
      for (const base of homes) {
        const [top, slug] = (within(base, target) ?? "").split(sep);
        if ((top !== "projects" && top !== "worktrees") || !slug || !PROJECT_SLUG_REGEX.test(slug)) continue;
        const record = await lookup.bySlug(slug);
        if (record) return record.id;
      }
    }
    const indexed = await options.findIndexedProject?.(path);
    if (indexed !== undefined) return indexed ?? undefined;
    // A folder project keeps its files anywhere in the home.
    const slugs = await lookup.slugs();
    if (slugs.length > MAX_PROJECTS_SCANNED) throw new ProjectFenceError("capacity");
    for (const slug of slugs) {
      const record = await lookup.bySlug(slug);
      if (!record) continue;
      const roots = [...new Set([await realOrSame(resolve(record.localPath)), resolve(record.localPath)])];
      if (roots.some((root) => targets.some((target) => within(root, target) !== null))) return record.id;
    }
    return undefined;
  }

  return {
    byRef,
    ofPath,
    async forLaunch(project, cwd, registerFolder = true) {
      const named = project ? await byRef(project) : undefined;
      const owning = await ofPath(cwd);
      if (named && owning && named !== owning) throw new TerminalAgentVerbError("invalid_request");
      if (named || owning || !registerFolder || !options.ensureFolder) return named ?? owning;
      const folder = await options.ensureFolder(cwd);
      if (folder.ok) return folder.project.id;
      // Existing unscoped launches can still use Home. A valid folder with
      // unavailable project storage cannot silently bypass project admission.
      if (folder.status === 400) return undefined;
      if (folder.error.code === "folder_project_limit") throw new TerminalAgentVerbError("folder_project_limit");
      throw new ProjectFenceError(folder.status === 409 ? "conflict" : "unavailable");
    },
  };
}
