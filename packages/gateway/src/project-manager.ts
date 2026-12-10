import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod/v4";
import type { Kysely } from "kysely";
import { createProjectFolderLock } from "./project-folder-lock.js";
import { createFolderProjectMetadata } from "./project-folder-metadata.js";
import { atomicWriteJson, readJsonFile, withProjectLock, type OwnerScope } from "./state-ops.js";
import { containsDeniedFileApiPath, resolveExistingFileApiPath } from "./path-security.js";
import { isMatrixManagedProjectSource } from "./project-registry-layout.js";
import { initializeScratchRepository, prepareFolderWorktreeBase } from "./project-scratch.js";
import { createProjectRegistry, PROJECT_SLUG_REGEX } from "./project-registry.js";
import { removeValidatedLegacyProjectState } from "./legacy-project-state.js";
import { projectStateRecoveryDir } from "./bounded-json-file.js";
import { reconcileProjectIdentityIndex } from "./project-identity-index.js";
import { getGithubDeveloperStatus, githubDeveloperSshCommand } from "./github-developer-status.js";
import { githubOwnerEnvironment } from "./github-owner-environment.js";

export { PROJECT_SLUG_REGEX } from "./project-registry.js";

export type ProjectKind = "scratch" | "github" | "folder";
export type ProjectVisibility = "active" | "archived" | "all";

export interface ProjectConfig {
  id: string;
  name: string;
  description?: string;
  pinned?: boolean;
  worktreePerTask?: boolean;
  slug: string;
  kind: ProjectKind;
  folderRuntimeSlot?: string;
  remote?: string;
  localPath: string;
  defaultBranch?: string;
  addedAt: string;
  updatedAt: string;
  ownerScope: OwnerScope;
  archivedAt?: string;
  deletingAt?: string;
  createRequestId?: string;
  createRequestFingerprint?: string;
  legacyKindInferred?: true;
  github?: {
    owner: string;
    repo: string;
    htmlUrl: string;
    authState: "unknown" | "ok" | "required" | "rate_limited" | "error";
    lastPrRefreshAt?: string;
    lastBranchRefreshAt?: string;
  };
}

export interface PullRequestSummary {
  number: number;
  title: string;
  author: string | null;
  headRef: string;
  baseRef: string;
  state: string;
}

export interface BranchSummary {
  name: string;
  current?: boolean;
  default?: boolean;
}

export interface ProjectCodeMetadata {
  path: string;
  repository: string | null;
  isGitRepository: boolean;
  branch: string | null;
  clean: boolean | null;
  ahead: number;
  behind: number;
  hasUpstream: boolean;
}

export interface GithubRepoSummary {
  nameWithOwner: string;
  url: string;
  description: string | null;
  primaryLanguage: string | null;
  stargazerCount: number;
  updatedAt: string;
}

export interface WorkspaceError {
  code: string;
  message: string;
}

type CommandRunner = (
  command: string,
  args: string[],
  options: { cwd: string; timeout: number; maxBuffer?: number; env?: NodeJS.ProcessEnv },
) => Promise<{ stdout: string; stderr: string }>;

type Result<T> = { ok: true; status?: number } & T;
type Failure = { ok: false; status: number; error: WorkspaceError };
type CreateProjectMode = ProjectKind;

const DEFAULT_TIMEOUT_MS = 10_000;
const CLONE_TIMEOUT_MS = 5 * 60_000;
const MAX_PROJECT_ID_INDEX_ENTRIES = 10_000;

const GitHubUrlSchema = z.string().trim().min(1).max(512);
const SlugSchema = z.string().trim().regex(PROJECT_SLUG_REGEX);
const ProjectIdSchema = z.string().regex(/^proj_[A-Za-z0-9_-]{1,128}$/);
const ProjectNameSchema = z.string().trim().min(1).max(128);
const ProjectDescriptionSchema = z.string().trim().max(1_000).optional();
const CreateRequestIdSchema = z.string().min(5).max(132).regex(/^req_[A-Za-z0-9_-]+$/);

const BRANCH_FORBIDDEN_CHARS = /[\x00-\x20 ~^:?*[\]\\]/;

// git-check-ref-format rules, tightened for CLI safety: a branch is passed
// to `git clone --branch` as a single argv value, so anything ref-illegal or
// option-looking is rejected before it reaches the shell-free execFile call.
export function isValidGitBranchName(value: string): boolean {
  if (value.length < 1 || value.length > 200) return false;
  if (BRANCH_FORBIDDEN_CHARS.test(value)) return false;
  if (value.startsWith("-") || value.startsWith(".") || value.startsWith("/")) return false;
  if (value.endsWith("/") || value.endsWith(".") || value.endsWith(".lock")) return false;
  if (value.includes("..") || value.includes("@{") || value.includes("//")) return false;
  if (value.split("/").some((component) => component.startsWith(".") || component.endsWith(".lock"))) return false;
  if (value === "@") return false;
  return true;
}

export const GitBranchSchema = z.string().trim().min(1).max(200).refine(isValidGitBranchName);

const execFileAsync = promisify(execFile);

function createRequestFingerprint(input: {
  mode: CreateProjectMode;
  slug: string;
  name?: string;
  description?: string;
  localPath?: string;
  repositoryUrl?: string;
  branch?: string;
  worktreePerTask?: boolean;
  ownerScope: OwnerScope;
}): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function isIdempotentProjectRetry(input: {
  existing: ProjectConfig | null;
  clientRequestId?: string;
  fingerprint: string;
}): ProjectConfig | null {
  return (
    input.existing && input.clientRequestId &&
    input.existing.createRequestId === input.clientRequestId &&
    input.existing.createRequestFingerprint === input.fingerprint
  ) ? input.existing : null;
}

const defaultRunCommand: CommandRunner = async (command, args, options) => {
  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd: options.cwd,
    timeout: options.timeout,
    encoding: "utf-8",
    maxBuffer: options.maxBuffer ?? 2 * 1024 * 1024,
    env: options.env,
  });
  return { stdout, stderr };
};

function genericError(status: number, code: string, message: string): Failure {
  return { ok: false, status, error: { code, message } };
}

function isNotAGitRepositoryError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const stderr = "stderr" in err && typeof (err as { stderr?: unknown }).stderr === "string"
    ? (err as { stderr: string }).stderr
    : "";
  return /not a git repository/i.test(stderr) || /not a git repository/i.test(err.message);
}

function isMissingGitUpstreamError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const stderr = "stderr" in err && typeof (err as { stderr?: unknown }).stderr === "string"
    ? (err as { stderr: string }).stderr
    : "";
  return /no upstream configured|no such branch.*@\{upstream\}|ambiguous argument.*@\{upstream\}|HEAD does not point to a branch/i.test(`${err.message}\n${stderr}`);
}

function repositoryNameFromRemote(remote: string | undefined): string | null {
  if (!remote) return null;
  const github = validateGitHubUrl(remote);
  if (github.ok) return `${github.owner}/${github.repo}`;
  const normalized = remote.replace(/\.git\/?$/, "").replace(/\/$/, "");
  const match = /(?:[:/])([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(normalized);
  return match ? `${match[1]}/${match[2]}` : null;
}

function nowIso(now?: () => string): string {
  return now ? now() : new Date().toISOString();
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw err;
  }
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  return slug.length > 0 ? slug : `repo-${randomUUID().slice(0, 8)}`;
}

export function validateGitHubUrl(input: string):
  | { ok: true; owner: string; repo: string; htmlUrl: string; cloneUrl: string }
  | { ok: false; code: "invalid_repository_url"; message: string } {
  const parsed = GitHubUrlSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, code: "invalid_repository_url", message: "Repository URL must point to GitHub" };
  }
  const value = parsed.data;
  const patterns = [
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
    /^github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
    /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(value);
    if (!match) continue;
    const owner = match[1];
    const repo = match[2];
    if (!owner || !repo || owner.startsWith(".") || repo.startsWith(".")) break;
    return {
      ok: true,
      owner,
      repo,
      htmlUrl: `https://github.com/${owner}/${repo}`,
      cloneUrl: `git@github.com:${owner}/${repo}.git`,
    };
  }
  return { ok: false, code: "invalid_repository_url", message: "Repository URL must point to GitHub" };
}

function projectPath(homePath: string, slug: string): string {
  return join(homePath, "projects", slug);
}

// OS-owned subtrees that must never become an agent-accessible project root.
// A folder project's localPath is handed to shells and coding-agent sandboxes
// as a workspace cwd, so granting these would expose kernel/agent state.
const PROTECTED_FOLDER_PROJECT_PREFIXES = ["system", "agents"];

function isProtectedFolderProjectPath(homePath: string, resolvedPath: string): boolean {
  const rel = relative(resolve(homePath), resolvedPath);
  if (rel === "") return true;
  const firstSegment = rel.split(sep)[0];
  if (firstSegment === undefined) return false;
  // Every top-level dot directory under the Matrix home is owner or tool
  // state (.trash, .hermes, .claude, .codex, .ssh, ...), never a user
  // workspace; deny the whole class instead of chasing individual names.
  if (firstSegment.startsWith(".")) return true;
  // Selecting the whole workspace root would make every sibling project
  // writable. Direct children remain valid owner workspaces.
  if (rel === "projects") return true;
  return PROTECTED_FOLDER_PROJECT_PREFIXES.includes(firstSegment);
}

async function isManagedProjectContainer(homePath: string, resolvedPath: string): Promise<boolean> {
  const rel = relative(join(resolve(homePath), "projects"), resolvedPath);
  const segments = rel.split(sep);
  if (rel === "" || rel.startsWith("..") || segments.length < 1) return false;
  const registry = createProjectRegistry({ homePath });
  const project = await registry.readConfig<ProjectConfig | Omit<ProjectConfig, "kind">>(segments[0]!);
  if (!project) return false;
  const kind = normalizeProjectConfig(homePath, project).kind;
  if (kind === "folder") return false;
  const managedRoot = join(resolve(homePath), "projects", segments[0]!);
  const localPath = resolve(project.localPath);
  if (localPath !== managedRoot && !localPath.startsWith(`${managedRoot}${sep}`)) return false;
  // A legacy managed container and its managed worktree roots stay behind
  // the project/worktree APIs. An unrelated owner checkout is not blocked
  // merely because one of its own directories happens to be named worktrees.
  return segments.length === 1 || segments[1] === "worktrees";
}

async function resolveEligibleProjectWorkingDirectory(
  homePath: string,
  project: ProjectConfig,
): Promise<string | null> {
  try {
    const lexicalPath = resolve(project.localPath);
    const stats = await lstat(lexicalPath);
    if (!stats.isDirectory() || stats.isSymbolicLink()) return null;

    const realHomePath = await realpath(homePath);
    const realLocalPath = await realpath(lexicalPath);
    const relativeToHome = relative(realHomePath, realLocalPath);
    if (
      relativeToHome === ""
      || relativeToHome.startsWith(`..${sep}`)
      || relativeToHome === ".."
      || isAbsolute(relativeToHome)
      || isProtectedFolderProjectPath(realHomePath, realLocalPath)
      || containsDeniedFileApiPath(realHomePath, realLocalPath)
    ) {
      return null;
    }

    const projectsRoot = join(realHomePath, "projects");
    if (project.kind !== "folder") {
      const managedRoot = join(projectsRoot, project.slug, "repo");
      return realLocalPath === managedRoot || realLocalPath.startsWith(`${managedRoot}${sep}`)
        ? realLocalPath
        : null;
    }

    return await isManagedProjectContainer(realHomePath, realLocalPath)
      ? null
      : realLocalPath;
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") return null;
    }
    throw error;
  }
}

function classifyLegacyProject(homePath: string, config: Omit<ProjectConfig, "kind">): ProjectKind {
  if (config.github || config.remote) return "github";
  const managedRoot = projectPath(homePath, config.slug);
  const localPath = resolve(config.localPath);
  return localPath === managedRoot || localPath.startsWith(`${managedRoot}${sep}`) ? "scratch" : "folder";
}

function normalizeProjectConfig(homePath: string, config: ProjectConfig | Omit<ProjectConfig, "kind">): ProjectConfig {
  if ("kind" in config && (config.kind === "scratch" || config.kind === "github" || config.kind === "folder")) {
    return config;
  }
  return { ...config, kind: classifyLegacyProject(homePath, config), legacyKindInferred: true };
}

function ownerScopeMatches(actual: OwnerScope, expected?: OwnerScope): boolean {
  return !expected || (actual.type === expected.type && actual.id === expected.id);
}

async function readProjectConfig(homePath: string, slug: string): Promise<ProjectConfig | null> {
  const config = await createProjectRegistry({ homePath })
    .readConfig<ProjectConfig | Omit<ProjectConfig, "kind">>(slug);
  return config ? normalizeProjectConfig(homePath, config) : null;
}

async function readProjectDeletionTombstone(homePath: string, slug: string): Promise<ProjectConfig | null> {
  const config = await createProjectRegistry({ homePath })
    .readTombstone<ProjectConfig | Omit<ProjectConfig, "kind">>(slug);
  return config ? normalizeProjectConfig(homePath, config) : null;
}

function normalizePr(raw: unknown): PullRequestSummary | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.number !== "number" || typeof value.title !== "string") return null;
  const author = typeof value.author === "object" && value.author !== null
    ? (value.author as Record<string, unknown>).login
    : null;
  return {
    number: value.number,
    title: value.title,
    author: typeof author === "string" ? author : null,
    headRef: typeof value.headRefName === "string" ? value.headRefName : "",
    baseRef: typeof value.baseRefName === "string" ? value.baseRefName : "",
    state: typeof value.state === "string" ? value.state : "UNKNOWN",
  };
}

export function createProjectManager(options: {
  homePath: string;
  runCommand?: CommandRunner;
  now?: () => string;
  ownerDatabase?: () => Kysely<any> | null | undefined;
  runtimeSlot?: string;
}) {
  const homePath = resolve(options.homePath);
  const commandRunner = options.runCommand ?? defaultRunCommand;
  const env = githubOwnerEnvironment(homePath);
  const runCommand: CommandRunner = (command, args, commandOptions) => commandRunner(command, args, {
    ...commandOptions,
    env: commandOptions.env ?? env,
  });
  const registry = createProjectRegistry({ homePath });
  const runtimeSlot = options.runtimeSlot ?? "primary";

  async function cloneInto(url: string, destination: string, cwd: string, branch?: string): Promise<void> {
    await runCommand(
      "git",
      ["clone", ...(branch ? ["--branch", branch] : []), "--", url, destination],
      {
        cwd,
        timeout: CLONE_TIMEOUT_MS,
        env: {
          ...env,
          // Owner Git URL rewrites must not bypass the account and host checked above.
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_ALLOW_PROTOCOL: "ssh",
          GIT_SSH_COMMAND: githubDeveloperSshCommand(homePath),
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    );
  }

  const folderProjects = createFolderProjectMetadata({
    homePath, runtimeSlot, now: options.now,
    lock: createProjectFolderLock(options.ownerDatabase ?? (() => null)),
    readProject: async slug => {
      const record = await registry.peekConfig<ProjectConfig | Omit<ProjectConfig, "kind">>(slug);
      return record ? normalizeProjectConfig(homePath, record) : null;
    },
    isManagedContainer: path => isManagedProjectContainer(homePath, path),
  });

  return {
    readFolderMetadata: folderProjects.readFolderMetadata,
    ensureFolderProject: folderProjects.ensureFolderProject,
    async cloneRepositoryToFolder(url: string, destination: string, parent: string): Promise<void> {
      const repository = validateGitHubUrl(url);
      if (!repository.ok) throw new Error("Invalid repository");
      const github = await getGithubDeveloperStatus({ homePath, runCommand });
      if (!github.authenticated || github.gitProtocol !== "ssh" || github.sshStatus !== "verified") {
        throw new Error("GitHub Developer connection unavailable");
      }
      await cloneInto(repository.cloneUrl, destination, parent);
    },
    async createProject(input: {
      url?: string;
      slug?: string;
      name?: string;
      description?: string;
      path?: string;
      branch?: string;
      mode?: CreateProjectMode;
      worktreePerTask?: boolean;
      ownerScope?: OwnerScope;
      clientRequestId?: string;
    }): Promise<Result<{ project: ProjectConfig }> | Failure> {
      if (input.clientRequestId && !CreateRequestIdSchema.safeParse(input.clientRequestId).success) {
        return genericError(400, "invalid_request", "Project request is invalid");
      }
      if (input.branch !== undefined && !GitBranchSchema.safeParse(input.branch).success) {
        return genericError(400, "invalid_branch", "Branch name is invalid");
      }
      const parsedDescription = ProjectDescriptionSchema.safeParse(input.description);
      if (!parsedDescription.success) {
        return genericError(400, "invalid_project_description", "Project description is invalid");
      }
      const description = parsedDescription.data || undefined;
      // Missing stays missing so legacy creation fingerprints still replay.
      const policy = input.worktreePerTask === undefined ? {} : { worktreePerTask: input.worktreePerTask };
      const mode = input.mode ?? (input.url ? "github" : "scratch");
      if (mode === "folder") {
        const name = input.name?.trim() || "";
        if (!name) return genericError(400, "invalid_project_name", "Project name is required");
        const slug = input.slug ? input.slug.trim() : slugify(name);
        if (!SlugSchema.safeParse(slug).success) {
          return genericError(400, "invalid_slug", "Project slug is invalid");
        }
        const localPath = input.path ? resolveExistingFileApiPath(homePath, input.path) : null;
        if (!localPath) {
          return genericError(400, "invalid_project_path", "Project folder is invalid");
        }
        let realLocalPath: string;
        let realHomePath: string;
        try {
          const stats = await lstat(localPath);
          if (!stats.isDirectory()) {
            return genericError(400, "invalid_project_path", "Project folder is invalid");
          }
          realLocalPath = await realpath(localPath);
          realHomePath = await realpath(homePath);
        } catch (err: unknown) {
          console.warn(
            "[projects] folder project path became unreadable:",
            err instanceof Error ? err.message : String(err),
          );
          return genericError(400, "invalid_project_path", "Project folder is invalid");
        }
        // Check the lexical path AND the fully resolved path against the same
        // rules so a symlinked ancestor cannot alias a protected subtree. The
        // registry now lives under system/projects, so ordinary owner folders
        // below projects are valid workspaces.
        for (const candidate of [
          { base: homePath, path: localPath },
          { base: realHomePath, path: realLocalPath },
        ]) {
          if (
            isProtectedFolderProjectPath(candidate.base, candidate.path)
            || await isManagedProjectContainer(candidate.base, candidate.path)
            // An ancestor of a denied subtree (data/browser-profiles holds
            // persistent browser login state) would expose it as part of the
            // agent-writable workspace.
            || containsDeniedFileApiPath(candidate.base, candidate.path)
          ) {
            return genericError(400, "invalid_project_path", "Project folder is invalid");
          }
        }
        const ownerScope = input.ownerScope ?? { type: "user" as const, id: "local" };
        const fingerprint = createRequestFingerprint({ mode, slug, name, description, localPath: realLocalPath, ownerScope, ...policy });
        const create = () => withProjectLock(slug, async (): Promise<Result<{ project: ProjectConfig }> | Failure> => {
          if (await registry.hasTombstone(slug)) {
            return genericError(409, "slug_conflict", "Project slug already exists");
          }
          if (input.worktreePerTask && !await pathExists(registry.configPath(slug)) && !await prepareFolderWorktreeBase(realLocalPath, homePath)) {
            return genericError(409, "project_requires_git", "Choose an empty folder or a Git repository with a commit");
          }
          const timestamp = nowIso(options.now);
          const project: ProjectConfig = {
            id: `proj_${randomUUID()}`,
            name,
            description,
            slug,
            kind: "folder",
            folderRuntimeSlot: options.ownerDatabase?.() ? runtimeSlot : undefined,
            // Persist the fully resolved path: session launches use the stored
            // localPath as cwd/sandbox root without rerunning these checks, so
            // a symlink ancestor repointed at a protected subtree later must
            // not be able to bypass the validation that ran here.
            localPath: realLocalPath,
            addedAt: timestamp,
            updatedAt: timestamp,
            ownerScope,
            ...policy,
            createRequestId: input.clientRequestId,
            createRequestFingerprint: input.clientRequestId ? fingerprint : undefined,
          };
          const created = await registry.createConfig(slug, project);
          if (!created) {
            const existing = await readProjectConfig(homePath, slug);
            const idempotentProject = isIdempotentProjectRetry({
              existing,
              clientRequestId: input.clientRequestId,
              fingerprint,
            });
            if (idempotentProject) {
              return { ok: true, status: 200, project: idempotentProject };
            }
            return genericError(409, "slug_conflict", "Project slug already exists");
          }
          return { ok: true, status: 201, project };
        });
        return options.ownerDatabase?.()
          ? folderProjects.registerLegacyFolder({
            path: relative(realHomePath, realLocalPath), ownerScope, slug,
          }, create)
          : create();
      }
      if (mode === "scratch") {
        const name = input.name?.trim() || input.slug?.trim() || "";
        if (!name) {
          return genericError(400, "invalid_project_name", "Project name is required");
        }
        const slug = input.slug ? input.slug.trim() : slugify(name);
        if (!SlugSchema.safeParse(slug).success) {
          return genericError(400, "invalid_slug", "Project slug is invalid");
        }
        const ownerScope = input.ownerScope ?? { type: "user" as const, id: "local" };
        const fingerprint = createRequestFingerprint({ mode, slug, name, description, ownerScope, ...policy });
        return withProjectLock(slug, async () => {
          const targetProjectPath = projectPath(homePath, slug);
          if (
            await pathExists(targetProjectPath)
            || await registry.hasTombstone(slug)
          ) {
            const existing = await readProjectConfig(homePath, slug);
            const idempotentProject = isIdempotentProjectRetry({
              existing,
              clientRequestId: input.clientRequestId,
              fingerprint,
            });
            if (idempotentProject) {
              return { ok: true, status: 200, project: idempotentProject };
            }
            return genericError(409, "slug_conflict", "Project slug already exists");
          }
          const repoPath = join(targetProjectPath, "repo");
          try {
            await initializeScratchRepository(targetProjectPath, homePath);
          } catch (error: unknown) {
            console.warn("[project-manager] scratch Git initialization failed", error instanceof Error ? error.name : "UnknownError");
            return genericError(503, "project_init_failed", "Project could not be initialized");
          }
          const timestamp = nowIso(options.now);
          const project: ProjectConfig = {
            id: `proj_${randomUUID()}`,
            name,
            description,
            slug,
            kind: "scratch",
            localPath: repoPath,
            defaultBranch: "main",
            addedAt: timestamp,
            updatedAt: timestamp,
            ownerScope,
            ...policy,
            createRequestId: input.clientRequestId,
            createRequestFingerprint: input.clientRequestId ? fingerprint : undefined,
          };
          await registry.writeConfig(slug, project);
          return { ok: true, status: 201, project };
        });
      }

      if (!input.url) {
        return genericError(400, "invalid_repository_url", "Repository URL must point to GitHub");
      }
      const github = validateGitHubUrl(input.url);
      if (!github.ok) {
        return genericError(400, github.code, github.message);
      }
      const slug = input.slug ? input.slug.trim() : slugify(github.repo);
      if (!SlugSchema.safeParse(slug).success) {
        return genericError(400, "invalid_slug", "Project slug is invalid");
      }
      const ownerScope = input.ownerScope ?? { type: "user" as const, id: "local" };
      const name = input.name?.trim() || github.repo;
      if (!ProjectNameSchema.safeParse(name).success) {
        return genericError(400, "invalid_project_name", "Project name is invalid");
      }
      const fingerprint = createRequestFingerprint({
        mode,
        slug,
        name,
        description,
        repositoryUrl: github.htmlUrl,
        branch: input.branch,
        ownerScope,
        ...policy,
      });
      return withProjectLock(slug, async () => {
        const targetProjectPath = projectPath(homePath, slug);
        if (
          await pathExists(targetProjectPath)
          || await registry.hasTombstone(slug)
        ) {
          const existing = await readProjectConfig(homePath, slug);
          const idempotentProject = isIdempotentProjectRetry({
            existing,
            clientRequestId: input.clientRequestId,
            fingerprint,
          });
          if (idempotentProject) {
            return { ok: true, status: 200, project: idempotentProject };
          }
          return genericError(409, "slug_conflict", "Project slug already exists");
        }

        const githubStatus = await getGithubDeveloperStatus({ homePath, runCommand });
        if (!githubStatus.authenticated) {
          return genericError(424, "github_auth_required", "GitHub authentication is required");
        }
        if (githubStatus.gitProtocol !== "ssh" || githubStatus.sshStatus !== "verified") {
          return genericError(424, "github_ssh_setup_required", "Finish GitHub Developer setup in Connect Apps before cloning.");
        }

        const stagingRoot = join(homePath, "system", "clone-staging");
        const stagingPath = join(stagingRoot, `${slug}-${randomUUID()}`);
        const repoPath = join(targetProjectPath, "repo");
        await mkdir(stagingRoot, { recursive: true });

        try {
          await cloneInto(github.cloneUrl, stagingPath, stagingRoot, input.branch);
          if (!await pathExists(stagingPath)) {
            await mkdir(stagingPath, { recursive: true });
          }
          await mkdir(targetProjectPath, { recursive: true });
          await rename(stagingPath, repoPath);
        } catch (err: unknown) {
          console.warn("[project-manager] Clone failed", err instanceof Error ? err.name : "UnknownError");
          await rm(stagingPath, { recursive: true, force: true });
          await rm(targetProjectPath, { recursive: true, force: true });
          return genericError(502, "clone_failed", "Repository clone failed");
        }

        const timestamp = nowIso(options.now);
        const project: ProjectConfig = {
          id: `proj_${randomUUID()}`,
          name,
          description,
          slug,
          kind: "github",
          remote: github.cloneUrl,
          localPath: repoPath,
          addedAt: timestamp,
          updatedAt: timestamp,
          ownerScope,
          ...policy,
          createRequestId: input.clientRequestId,
          createRequestFingerprint: input.clientRequestId ? fingerprint : undefined,
          github: {
            owner: github.owner,
            repo: github.repo,
            htmlUrl: github.htmlUrl,
            authState: "ok",
          },
        };
        await registry.writeConfig(slug, project);
        return { ok: true, status: 201, project };
      });
    },

    async listManagedProjects(input: {
      visibility?: ProjectVisibility;
      ownerScope?: OwnerScope;
    } = {}): Promise<{ projects: ProjectConfig[]; nextCursor: null }> {
      const projects: ProjectConfig[] = [];
      const visibility = input.visibility ?? "active";
      for (const slug of await registry.listSlugs()) {
        const project = await readProjectConfig(homePath, slug);
        if (!project || !ownerScopeMatches(project.ownerScope, input.ownerScope) || project.deletingAt) continue;
        const archived = project.archivedAt !== undefined;
        if (visibility === "active" && archived) continue;
        if (visibility === "archived" && !archived) continue;
        projects.push(project);
      }
      projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return { projects, nextCursor: null };
    },

    async listDeletingProjects(): Promise<{ projects: ProjectConfig[]; nextCursor: null }> {
      const projects: ProjectConfig[] = [];
      for (const slug of await registry.listSlugs()) {
        const project = await readProjectConfig(homePath, slug);
        if (project?.deletingAt) projects.push(project);
      }
      for (const slug of await registry.listTombstoneSlugs()) {
        const project = await readProjectDeletionTombstone(homePath, slug);
        if (!project?.deletingAt) continue;
        const duplicateIndex = projects.findIndex((candidate) => candidate.slug === project.slug);
        if (duplicateIndex >= 0) projects[duplicateIndex] = project;
        else projects.push(project);
      }
      projects.sort((a, b) => a.deletingAt!.localeCompare(b.deletingAt!));
      return { projects, nextCursor: null };
    },

    async getProjectById(
      ownerScope: OwnerScope,
      projectId: string,
    ): Promise<Result<{ project: ProjectConfig }> | Failure> {
      if (!ProjectIdSchema.safeParse(projectId).success) {
        return genericError(400, "invalid_project_id", "Project reference is invalid");
      }
      const result = await reconcileProjectIdentityIndex({
        ownerScope,
        projectId,
        maxEntries: MAX_PROJECT_ID_INDEX_ENTRIES,
        listSlugs: () => registry.listSlugs(),
        readProject: (slug) => readProjectConfig(homePath, slug),
      });
      if (result.kind === "found") return { ok: true, project: result.project };
      if (result.kind === "conflict") {
        return genericError(409, "project_identity_conflict", "Project identity requires repair");
      }
      if (result.kind === "capacity") {
        return genericError(503, "project_index_unavailable", "Project lookup is unavailable");
      }
      return genericError(404, "not_found", "Project was not found");
    },

    async getProject(
      slug: string,
      ownerScope?: OwnerScope,
    ): Promise<Result<{ project: ProjectConfig }> | Failure> {
      if (!SlugSchema.safeParse(slug).success) {
        return genericError(400, "invalid_slug", "Project slug is invalid");
      }
      const project = await readProjectConfig(homePath, slug);
      if (
        !project
        || !ownerScopeMatches(project.ownerScope, ownerScope)
        || project.archivedAt
        || project.deletingAt
      ) {
        return genericError(404, "not_found", "Project was not found");
      }
      return { ok: true, project };
    },

    async resolveProjectWorkingDirectory(project: ProjectConfig): Promise<string | null> {
      return resolveEligibleProjectWorkingDirectory(homePath, project);
    },

    async getProjectForLifecycle(input: {
      slug: string;
      ownerScope: OwnerScope;
    }): Promise<Result<{ project: ProjectConfig }> | Failure> {
      if (!SlugSchema.safeParse(input.slug).success) {
        return genericError(400, "invalid_slug", "Project slug is invalid");
      }
      const project = await readProjectConfig(homePath, input.slug)
        ?? await readProjectDeletionTombstone(homePath, input.slug);
      if (!project || !ownerScopeMatches(project.ownerScope, input.ownerScope)) {
        return genericError(404, "not_found", "Project was not found");
      }
      return { ok: true, project };
    },

    async setProjectLifecycleState(input: {
      slug: string;
      ownerScope: OwnerScope;
      archivedAt?: string | null;
      deletingAt?: string | null;
    }): Promise<Result<{ project: ProjectConfig }> | Failure> {
      const current = await this.getProjectForLifecycle(input);
      if (!current.ok) return current;
      const updated: ProjectConfig = {
        ...current.project,
        updatedAt: nowIso(options.now),
      };
      if (input.archivedAt !== undefined) {
        if (input.archivedAt === null) delete updated.archivedAt;
        else updated.archivedAt = input.archivedAt;
      }
      if (input.deletingAt !== undefined) {
        if (input.deletingAt === null) delete updated.deletingAt;
        else updated.deletingAt = input.deletingAt;
      }
      await registry.writeConfig(input.slug, updated);
      if (updated.deletingAt) {
        await registry.writeTombstone(input.slug, updated);
      } else {
        await registry.removeTombstone(input.slug, current.project);
      }
      return { ok: true, project: updated };
    },

    async removeManagedProject(input: {
      slug: string;
      ownerScope: OwnerScope;
    }): Promise<{ ok: true } | Failure> {
      const current = await this.getProjectForLifecycle(input);
      if (!current.ok) return current;
      if (current.project.deletingAt) {
        await registry.writeTombstone(input.slug, current.project);
      }
      if (isMatrixManagedProjectSource(homePath, current.project)) {
        await rm(projectPath(homePath, input.slug), { recursive: true, force: true });
      }
      await removeValidatedLegacyProjectState({
        projectSlug: input.slug,
        tasksDir: registry.legacyTasksDir(input.slug),
        previewsDir: registry.legacyPreviewsDir(input.slug),
        recoveryDir: projectStateRecoveryDir(homePath),
      });
      await registry.removeConfig(input.slug);
      await registry.removeTombstone(input.slug, current.project);
      return { ok: true };
    },

    async getGithubStatus() {
      return getGithubDeveloperStatus({ homePath, runCommand });
    },

    async listPullRequests(slug: string, ownerScope?: OwnerScope): Promise<Result<{ prs: PullRequestSummary[]; refreshedAt: string }> | Failure> {
      const projectResult = await this.getProject(slug, ownerScope);
      if (!projectResult.ok) return projectResult;
      const project = projectResult.project;
      if (!project.github) {
        return { ok: true, prs: [], refreshedAt: nowIso(options.now) };
      }
      try {
        const result = await runCommand(
          "gh",
          ["pr", "list", "--repo", `${project.github.owner}/${project.github.repo}`, "--json", "number,title,author,headRefName,baseRefName,state"],
          { cwd: project.localPath, timeout: DEFAULT_TIMEOUT_MS },
        );
        const parsed = JSON.parse(result.stdout) as unknown[];
        return {
          ok: true,
          prs: Array.isArray(parsed) ? parsed.map(normalizePr).filter((pr): pr is PullRequestSummary => pr !== null) : [],
          refreshedAt: nowIso(options.now),
        };
      } catch (err: unknown) {
        if (err instanceof Error) console.warn("[project-manager] Failed to list pull requests:", err.message);
        return genericError(502, "github_request_failed", "GitHub request failed");
      }
    },

    async listBranches(slug: string, ownerScope?: OwnerScope): Promise<Result<{ branches: BranchSummary[]; refreshedAt: string }> | Failure> {
      const projectResult = await this.getProject(slug, ownerScope);
      if (!projectResult.ok) return projectResult;
      const refreshedAt = nowIso(options.now);
      // Probe Git itself instead of checking for a local .git entry: a folder
      // project can point at a subdirectory of a repository (monorepo
      // packages) whose .git lives in an ancestor.
      let repoTopLevel: string;
      try {
        const probe = await runCommand("git", ["rev-parse", "--show-toplevel"], {
          cwd: projectResult.project.localPath,
          timeout: DEFAULT_TIMEOUT_MS,
        });
        repoTopLevel = probe.stdout.trim();
      } catch (err: unknown) {
        if (isNotAGitRepositoryError(err)) {
          return { ok: true, branches: [], refreshedAt };
        }
        if (err instanceof Error) console.warn("[project-manager] Failed to probe git worktree:", err.message);
        return genericError(502, "git_request_failed", "Git request failed");
      }
      try {
        // The Matrix home itself is a versioned Git repo; a plain folder that
        // resolves to it as its toplevel has no project branches to show.
        const [homeReal, repoReal] = await Promise.all([realpath(homePath), realpath(repoTopLevel)]);
        if (homeReal === repoReal) {
          return { ok: true, branches: [], refreshedAt };
        }
        const result = await runCommand("git", ["branch", "--list", "--format=%(refname:short)"], {
          cwd: projectResult.project.localPath,
          timeout: DEFAULT_TIMEOUT_MS,
        });
        return {
          ok: true,
          branches: result.stdout
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
            .map((name) => ({ name })),
          refreshedAt: nowIso(options.now),
        };
      } catch (err: unknown) {
        if (err instanceof Error) console.warn("[project-manager] Failed to list branches:", err.message);
        return genericError(502, "git_request_failed", "Git request failed");
      }
    },

    async getCodeMetadata(slug: string, ownerScope?: OwnerScope): Promise<Result<ProjectCodeMetadata> | Failure> {
      const projectResult = await this.getProject(slug, ownerScope);
      if (!projectResult.ok) return projectResult;
      const project = projectResult.project;
      let repository = project.github
        ? `${project.github.owner}/${project.github.repo}`
        : repositoryNameFromRemote(project.remote);
      let repoTopLevel: string;
      try {
        const probe = await runCommand("git", ["rev-parse", "--show-toplevel"], {
          cwd: project.localPath,
          timeout: DEFAULT_TIMEOUT_MS,
        });
        repoTopLevel = probe.stdout.trim();
      } catch (err: unknown) {
        if (isNotAGitRepositoryError(err)) {
          return {
            ok: true,
            path: project.localPath,
            repository,
            isGitRepository: false,
            branch: null,
            clean: null,
            ahead: 0,
            behind: 0,
            hasUpstream: false,
          };
        }
        console.warn("[project-manager] Failed to probe project git metadata:", err instanceof Error ? err.message : typeof err);
        return genericError(502, "git_request_failed", "Git request failed");
      }

      try {
        const [homeReal, repoReal] = await Promise.all([realpath(homePath), realpath(repoTopLevel)]);
        if (homeReal === repoReal) {
          return {
            ok: true,
            path: project.localPath,
            repository,
            isGitRepository: false,
            branch: null,
            clean: null,
            ahead: 0,
            behind: 0,
            hasUpstream: false,
          };
        }

        if (!repository) {
          try {
            const remote = await runCommand("git", ["remote", "get-url", "origin"], {
              cwd: project.localPath,
              timeout: DEFAULT_TIMEOUT_MS,
            });
            repository = repositoryNameFromRemote(remote.stdout.trim());
          } catch (err: unknown) {
            console.info("[project-manager] Project has no readable origin remote:", err instanceof Error ? err.message : typeof err);
          }
        }

        const statusResult = await runCommand("git", ["status", "--porcelain", "--untracked-files=normal"], {
          cwd: project.localPath,
          timeout: DEFAULT_TIMEOUT_MS,
        });
        const branchResult = await runCommand("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
          cwd: project.localPath,
          timeout: DEFAULT_TIMEOUT_MS,
        });
        const branchValue = branchResult.stdout.trim();
        const branch = branchValue && branchValue !== "HEAD" ? branchValue : null;
        let ahead = 0;
        let behind = 0;
        let hasUpstream = false;
        try {
          await runCommand("git", ["rev-parse", "--abbrev-ref", "@{upstream}"], {
            cwd: project.localPath,
            timeout: DEFAULT_TIMEOUT_MS,
          });
          const divergence = await runCommand("git", ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"], {
            cwd: project.localPath,
            timeout: DEFAULT_TIMEOUT_MS,
          });
          const [behindText, aheadText] = divergence.stdout.trim().split(/\s+/);
          behind = Number.parseInt(behindText ?? "0", 10);
          ahead = Number.parseInt(aheadText ?? "0", 10);
          if (!Number.isFinite(behind) || behind < 0) behind = 0;
          if (!Number.isFinite(ahead) || ahead < 0) ahead = 0;
          hasUpstream = true;
        } catch (err: unknown) {
          if (!isMissingGitUpstreamError(err)) {
            console.warn("[project-manager] Failed to read project upstream metadata:", err instanceof Error ? err.message : typeof err);
            return genericError(502, "git_request_failed", "Git request failed");
          }
        }
        return {
          ok: true,
          path: project.localPath,
          repository,
          isGitRepository: true,
          branch,
          clean: statusResult.stdout.trim().length === 0,
          ahead,
          behind,
          hasUpstream,
        };
      } catch (err: unknown) {
        console.warn("[project-manager] Failed to read project git metadata:", err instanceof Error ? err.message : typeof err);
        return genericError(502, "git_request_failed", "Git request failed");
      }
    },

    async listGithubRepos(opts: { search?: string; limit: number }): Promise<{ repos: GithubRepoSummary[] }> {
      const args = [
        "repo", "list",
        "--json", "nameWithOwner,url,description,primaryLanguage,stargazerCount,updatedAt",
        "--limit", String(opts.limit),
      ];
      const result = await runCommand("gh", args, { cwd: homePath, timeout: DEFAULT_TIMEOUT_MS });
      let parsed: unknown;
      try {
        parsed = JSON.parse(result.stdout);
      } catch (err: unknown) {
        console.warn("[project-manager] Failed to parse GitHub repo list:", err instanceof Error ? err.message : typeof err);
        throw new Error("github_repos_unparseable");
      }
      const list = Array.isArray(parsed) ? parsed : [];
      const term = opts.search?.toLowerCase();
      const repos: GithubRepoSummary[] = list
        .map((r: unknown) => {
          const raw = r as Record<string, unknown>;
          return {
            nameWithOwner: String(raw.nameWithOwner ?? ""),
            url: String(raw.url ?? ""),
            description: raw.description != null ? String(raw.description) : null,
            primaryLanguage:
              raw.primaryLanguage != null && typeof raw.primaryLanguage === "object"
                ? (String((raw.primaryLanguage as Record<string, unknown>).name ?? "") || null)
                : typeof raw.primaryLanguage === "string"
                  ? raw.primaryLanguage
                  : null,
            stargazerCount: Number(raw.stargazerCount ?? 0),
            updatedAt: String(raw.updatedAt ?? ""),
          };
        })
        .filter((r) => r.nameWithOwner && (!term || r.nameWithOwner.toLowerCase().includes(term)))
        .slice(0, opts.limit);
      return { repos };
    },
  };
}
