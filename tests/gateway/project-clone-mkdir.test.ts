import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import { createProjectManager } from "../../packages/gateway/src/project-manager.js";
import { createProjectFolders } from "../../packages/gateway/src/project-folders.js";
import { githubClonePrerequisiteResult } from "../helpers/github-clone-prerequisites.js";

const receiptRemovalRace = vi.hoisted(() => ({
  enabled: false,
  active: 0,
  maxActive: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rm: async (...args: unknown[]) => {
      const path = String(args[0]);
      if (receiptRemovalRace.enabled && path.endsWith("req_desktop_folder_expired_overlap.json")) {
        receiptRemovalRace.active += 1;
        receiptRemovalRace.maxActive = Math.max(receiptRemovalRace.maxActive, receiptRemovalRace.active);
        await new Promise((resolve) => setTimeout(resolve, 25));
        receiptRemovalRace.active -= 1;
      }
      return (actual.rm as (...rmArgs: unknown[]) => Promise<void>)(...args);
    },
  };
});

function jsonRequest(path: string, body: unknown): Request {
  const requestBody = path === "/api/projects/clone"
    && typeof body === "object"
    && body !== null
    && !("clientRequestId" in body)
    ? { ...body, clientRequestId: "req_test-default" }
    : body;
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody),
  });
}

function makeProjectManager(overrides: Record<string, unknown> = {}) {
  return {
    getGithubStatus: vi.fn(),
    createProject: vi.fn(async () => ({
      ok: true as const,
      status: 201,
      project: { id: "proj_1", name: "repo", slug: "repo", localPath: "/x", addedAt: "", updatedAt: "" },
    })),
    listManagedProjects: vi.fn(),
    getProject: vi.fn(),
    deleteProject: vi.fn(),
    listPullRequests: vi.fn(),
    listBranches: vi.fn(),
    listGithubRepos: vi.fn(),
    ...overrides,
  };
}

describe("project clone and mkdir routes", () => {
  let homePath: string;

  beforeEach(async () => {
    homePath = await mkdtemp(join(tmpdir(), "matrix-project-clone-mkdir-"));
  });

  afterEach(() => {
    rmSync(homePath, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  describe("POST /api/projects/clone", () => {
    it("creates a github project with slug and branch from the request", async () => {
      const projectManager = makeProjectManager();
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects/clone", {
        url: "https://github.com/owner/repo",
        name: "my-repo",
        displayName: "My product",
        branch: "main",
        clientRequestId: "req_clone-123",
        worktreePerTask: true,
      }));

      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.project.slug).toBe("repo");
      expect(projectManager.createProject).toHaveBeenCalledWith({
        mode: "github",
        url: "https://github.com/owner/repo",
        slug: "my-repo",
        name: "My product",
        description: undefined,
        branch: "main",
        clientRequestId: "req_clone-123",
        worktreePerTask: true,
        ownerScope: expect.anything(),
      });
    });

    it("allows omitting name and branch", async () => {
      const projectManager = makeProjectManager();
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects/clone", {
        url: "https://github.com/owner/repo.git",
        clientRequestId: "req_clone-456",
      }));

      expect(res.status).toBe(201);
      expect(projectManager.createProject).toHaveBeenCalledWith({
        mode: "github",
        url: "https://github.com/owner/repo.git",
        slug: undefined,
        name: undefined,
        branch: undefined,
        clientRequestId: "req_clone-456",
        ownerScope: expect.anything(),
      });
    });

    it("requires a valid idempotency key", async () => {
      const projectManager = makeProjectManager();
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects/clone", {
        url: "https://github.com/owner/repo",
        clientRequestId: "bad key",
      }));

      expect(res.status).toBe(400);
      expect(projectManager.createProject).not.toHaveBeenCalled();
    });

    it.each([
      "http://github.com/owner/repo",
      "https://user:pass@github.com/owner/repo",
      "https://user@github.com/owner/repo",
      "git@github.com:owner/repo.git",
      "ssh://git@github.com/owner/repo.git",
      "https://gitlab.com/owner/repo",
      "https://github.com.evil.com/owner/repo",
      "https://github.com/owner",
      "https://github.com/owner/repo/issues",
    ])("rejects non-https-GitHub URLs: %s", async (url) => {
      const projectManager = makeProjectManager();
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects/clone", { url }));

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("invalid_request");
      expect(body.error.message).not.toMatch(/github|url/i);
      expect(projectManager.createProject).not.toHaveBeenCalled();
    });

    it.each(["My Repo", "UPPER", "-lead", "under_score", "has space"])(
      "rejects names that are not safe slugs: %s",
      async (name) => {
        const projectManager = makeProjectManager();
        const app = createWorkspaceRoutes({ homePath, projectManager });

        const res = await app.request(jsonRequest("/api/projects/clone", {
          url: "https://github.com/owner/repo",
          name,
        }));

        expect(res.status).toBe(400);
        expect(projectManager.createProject).not.toHaveBeenCalled();
      },
    );

    it.each(["-x", "a..b", "a b", "a@{b}", ".x", "x.", "x/", "/x", "x.lock", "foo/.bar", "foo/bar.lock/baz", "a~b", "a^b", "a:b", "a?b", "a*b", "a[b", "a\\b"])(
      "rejects unsafe branch names: %s",
      async (branch) => {
        const projectManager = makeProjectManager();
        const app = createWorkspaceRoutes({ homePath, projectManager });

        const res = await app.request(jsonRequest("/api/projects/clone", {
          url: "https://github.com/owner/repo",
          branch,
        }));

        expect(res.status).toBe(400);
        expect(projectManager.createProject).not.toHaveBeenCalled();
      },
    );

    it.each(["main", "feature/x", "release-1.2", "dependabot/npm_and_yarn/foo-1.2.3", "v1.0.0"])(
      "accepts safe branch names: %s",
      async (branch) => {
        const projectManager = makeProjectManager();
        const app = createWorkspaceRoutes({ homePath, projectManager });

        const res = await app.request(jsonRequest("/api/projects/clone", {
          url: "https://github.com/owner/repo",
          branch,
        }));

        expect(res.status).toBe(201);
      },
    );

    it("maps manager conflicts to a generic 409", async () => {
      const projectManager = makeProjectManager({
        createProject: vi.fn(async () => ({
          ok: false as const,
          status: 409,
          error: { code: "slug_conflict", message: "Project slug already exists" },
        })),
      });
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects/clone", {
        url: "https://github.com/owner/repo",
      }));

      expect(res.status).toBe(409);
      await expect(res.json()).resolves.toEqual({
        error: { code: "slug_conflict", message: "Project slug already exists" },
      });
    });

    it.each([
      { protocol: "https", sshUser: null },
      { protocol: "ssh", sshUser: "another-account" },
    ])("requires owner SSH setup for $protocol with SSH account $sshUser", async ({ protocol, sshUser }) => {
      const runCommand = vi.fn(async (command: string, args: string[]) => (
        githubClonePrerequisiteResult(command, args, { protocol, sshUser })
      ));
      const projectManager = createProjectManager({ homePath, runCommand });
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects/clone", { url: "https://github.com/owner/repo" }));

      expect(res.status).toBe(424);
      await expect(res.json()).resolves.toMatchObject({ error: { code: "github_ssh_setup_required" } });
      expect(runCommand.mock.calls.some(([command, args]) => command === "git" && args[0] === "clone")).toBe(false);
      await expect(stat(join(homePath, "projects", "repo"))).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("maps clone failures without leaking git output", async () => {
      const projectManager = makeProjectManager({
        createProject: vi.fn(async () => ({
          ok: false as const,
          status: 502,
          error: { code: "clone_failed", message: "Repository clone failed" },
        })),
      });
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects/clone", {
        url: "https://github.com/owner/repo",
      }));

      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.error.code).toBe("clone_failed");
      expect(body.error.message).not.toMatch(/stderr|fatal|git /i);
    });

    it("applies body limits", async () => {
      const app = createWorkspaceRoutes({ homePath, projectManager: makeProjectManager() });
      const res = await app.request(jsonRequest("/api/projects/clone", {
        url: "https://github.com/owner/repo",
        padding: "x".repeat(70 * 1024),
      }));

      expect(res.status).toBe(413);
    });
  });

  describe("POST /api/projects branch passthrough", () => {
    it("passes the idempotency key to the project manager", async () => {
      const projectManager = makeProjectManager();
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects", {
        mode: "scratch",
        name: "My App",
        clientRequestId: "req_desktop_project_123",
      }));

      expect(res.status).toBe(201);
      expect(projectManager.createProject).toHaveBeenCalledWith(expect.objectContaining({
        clientRequestId: "req_desktop_project_123",
      }));
    });

    it("preserves the manager status for an idempotent replay", async () => {
      const projectManager = makeProjectManager({
        createProject: vi.fn(async () => ({
          ok: true as const,
          status: 200,
          project: { id: "proj_1", name: "My App", slug: "my-app", localPath: "/x", addedAt: "", updatedAt: "" },
        })),
      });
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects", {
        mode: "scratch",
        name: "My App",
        clientRequestId: "req_desktop_project_123",
      }));

      expect(res.status).toBe(200);
    });

    it("passes an optional branch to the project manager", async () => {
      const projectManager = makeProjectManager();
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects", {
        mode: "github",
        url: "https://github.com/owner/repo",
        branch: "develop",
      }));

      expect(res.status).toBe(201);
      expect(projectManager.createProject).toHaveBeenCalledWith(expect.objectContaining({ branch: "develop" }));
    });

    it("rejects an unsafe branch at the boundary", async () => {
      const projectManager = makeProjectManager();
      const app = createWorkspaceRoutes({ homePath, projectManager });

      const res = await app.request(jsonRequest("/api/projects", {
        mode: "github",
        url: "https://github.com/owner/repo",
        branch: "a..b",
      }));

      expect(res.status).toBe(400);
      expect(projectManager.createProject).not.toHaveBeenCalled();
    });
  });

  describe("project manager branch support", () => {
    it("reports missing GitHub CLI auth as a dependency failure, not Matrix session auth", async () => {
      const runCommand = vi.fn(async (command: string) => {
        if (command === "gh") throw new Error("not logged in");
        return { stdout: "", stderr: "" };
      });
      const manager = createProjectManager({ homePath, runCommand });

      const result = await manager.createProject({ mode: "github", url: "https://github.com/owner/repo" });

      expect(result).toEqual({
        ok: false,
        status: 424,
        error: { code: "github_auth_required", message: "GitHub authentication is required" },
      });
    });

    it("passes --branch to git clone when a branch is given", async () => {
      const runCommand = vi.fn(async (command: string, args: string[]) => githubClonePrerequisiteResult(command, args));
      const manager = createProjectManager({ homePath, runCommand });

      const result = await manager.createProject({
        mode: "github",
        url: "https://github.com/owner/repo",
        branch: "main",
      });

      expect(result.ok).toBe(true);
      const cloneCall = runCommand.mock.calls.find(([command, args]) => command === "git" && args[0] === "clone");
      expect(cloneCall).toBeDefined();
      const args = cloneCall![1];
      expect(args.slice(0, 3)).toEqual(["clone", "--branch", "main"]);
      expect(args).toContain("--");
    });

    it("clones without --branch when none is given", async () => {
      const runCommand = vi.fn(async (command: string, args: string[]) => githubClonePrerequisiteResult(command, args));
      const manager = createProjectManager({ homePath, runCommand });

      const result = await manager.createProject({ mode: "github", url: "https://github.com/owner/repo" });

      expect(result.ok).toBe(true);
      const cloneCall = runCommand.mock.calls.find(([command, args]) => command === "git" && args[0] === "clone");
      expect(cloneCall![1]).not.toContain("--branch");
    });

    it("rejects an unsafe branch before running any command", async () => {
      const runCommand = vi.fn(async (_command: string, _args: string[]) => ({ stdout: "", stderr: "" }));
      const manager = createProjectManager({ homePath, runCommand });

      const result = await manager.createProject({
        mode: "github",
        url: "https://github.com/owner/repo",
        branch: "a..b",
      });

      expect(result).toEqual({
        ok: false,
        status: 400,
        error: { code: "invalid_branch", message: "Branch name is invalid" },
      });
      expect(runCommand).not.toHaveBeenCalled();
    });
  });

  describe("folder project idempotency", () => {
    it("returns the original project when the same create request is retried", async () => {
      await mkdir(join(homePath, "workspaces", "my-app"), { recursive: true });
      const manager = createProjectManager({ homePath });
      const input = {
        mode: "folder" as const,
        name: "My App",
        path: "workspaces/my-app",
        clientRequestId: "req_desktop_project_123",
      };

      const first = await manager.createProject(input);
      const retry = await manager.createProject(input);

      expect(first.ok).toBe(true);
      expect(retry.ok).toBe(true);
      if (!first.ok || !retry.ok) throw new Error("expected idempotent project creation");
      expect(first.status).toBe(201);
      expect(retry.status).toBe(200);
      expect(retry.project.id).toBe(first.project.id);
      expect(retry.project.slug).toBe("my-app");
    });
  });

  describe("POST /api/projects/mkdir", () => {
    it("creates an owner workspace directly under projects by default", async () => {
      const app = createWorkspaceRoutes({ homePath });

      const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "fresh-app" }));

      expect(res.status).toBe(201);
      await expect(res.json()).resolves.toEqual({ path: "projects/fresh-app" });
      const created = await stat(join(homePath, "projects", "fresh-app"));
      expect(created.isDirectory()).toBe(true);
    });

    it("returns a generic 409 when the default target already exists and never overwrites", async () => {
      await mkdir(join(homePath, "projects", "taken"), { recursive: true });
      await writeFile(join(homePath, "projects", "taken", "config.json"), "{\"keep\":true}");
      const app = createWorkspaceRoutes({ homePath });

      const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "taken" }));

      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.error.code).toBe("folder_conflict");
      expect(body.error.message).not.toMatch(/projects|taken|EEXIST/i);
      await expect(readFile(join(homePath, "projects", "taken", "config.json"), "utf8")).resolves.toBe("{\"keep\":true}");
    });

    it("creates a folder under a custom parent inside the home", async () => {
      await mkdir(join(homePath, "code"), { recursive: true });
      const app = createWorkspaceRoutes({ homePath });

      const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "side-project", parent: "code" }));

      expect(res.status).toBe(201);
      await expect(res.json()).resolves.toEqual({ path: "code/side-project" });
      const created = await stat(join(homePath, "code", "side-project"));
      expect(created.isDirectory()).toBe(true);
    });

    it("connects a custom-parent folder returned by mkdir as a project", async () => {
      await mkdir(join(homePath, "apps"), { recursive: true });
      // An owner directory may already use the same name as the registry key.
      // Folder binding publishes Matrix metadata under system/projects rather
      // than reporting a false slug conflict or writing into owner space.
      await mkdir(join(homePath, "projects", "matrix-os", "symphony-workspaces"), { recursive: true });
      const app = createWorkspaceRoutes({ homePath });

      const mkdirResponse = await app.request(jsonRequest("/api/projects/mkdir", {
        name: "matrix-os",
        parent: "apps",
        clientRequestId: "req_desktop_folder_connect",
      }));
      expect(mkdirResponse.status).toBe(201);
      const folder = await mkdirResponse.json() as { path: string };

      const connectResponse = await app.request(jsonRequest("/api/projects", {
        name: "matrix-os",
        mode: "folder",
        path: folder.path,
        clientRequestId: "req_desktop_project_connect",
      }));

      expect(connectResponse.status).toBe(201);
      await expect(connectResponse.json()).resolves.toMatchObject({
        project: {
          name: "matrix-os",
          localPath: expect.stringMatching(/[/\\]apps[/\\]matrix-os$/),
        },
      });
      await expect(stat(join(homePath, "system", "projects", "matrix-os", "config.json"))).resolves.toBeTruthy();
    });

    it("returns the same custom folder for an idempotent mkdir retry", async () => {
      await mkdir(join(homePath, "code"), { recursive: true });
      const app = createWorkspaceRoutes({ homePath });
      const request = {
        name: "side-project",
        parent: "code",
        clientRequestId: "req_desktop_folder_123",
      };

      const first = await app.request(jsonRequest("/api/projects/mkdir", request));
      const retry = await app.request(jsonRequest("/api/projects/mkdir", request));

      expect(first.status).toBe(201);
      expect(retry.status).toBe(200);
      await expect(retry.json()).resolves.toEqual({ path: "code/side-project" });
    });

    it("does not let an expired mkdir receipt conflict with a new payload", async () => {
      await mkdir(join(homePath, "code"), { recursive: true });
      const manager = createProjectFolders({ homePath });
      const clientRequestId = "req_desktop_folder_expired";
      const ownerScope = { type: "user" as const, id: "user_123" };

      const first = await manager.createFolder({
        name: "old-project",
        parent: "code",
        clientRequestId,
        ownerScope,
      });
      expect(first.ok).toBe(true);

      const receiptPath = join(homePath, "system", "project-folder-requests", `${clientRequestId}.json`);
      const receipt = JSON.parse(await readFile(receiptPath, "utf8")) as Record<string, unknown>;
      await writeFile(receiptPath, JSON.stringify({ ...receipt, createdAt: "2020-01-01T00:00:00.000Z" }));

      const next = await manager.createFolder({
        name: "new-project",
        parent: "code",
        clientRequestId,
        ownerScope,
      });

      expect(next).toMatchObject({ ok: true, status: 201, path: "code/new-project" });
      const created = await stat(join(homePath, "code", "new-project"));
      expect(created.isDirectory()).toBe(true);
    });

    it("preserves the replacement receipt when expired mkdir retries overlap", async () => {
      await mkdir(join(homePath, "code"), { recursive: true });
      const clientRequestId = "req_desktop_folder_expired_overlap";
      const ownerScope = { type: "user" as const, id: "user_123" };
      const seedManager = createProjectFolders({ homePath });
      await seedManager.createFolder({
        name: "old-project",
        parent: "code",
        clientRequestId,
        ownerScope,
      });

      const receiptPath = join(homePath, "system", "project-folder-requests", `${clientRequestId}.json`);
      const receipt = JSON.parse(await readFile(receiptPath, "utf8")) as Record<string, unknown>;
      await writeFile(receiptPath, JSON.stringify({ ...receipt, createdAt: "2020-01-01T00:00:00.000Z" }));
      const request = {
        name: "new-project",
        parent: "code",
        clientRequestId,
        ownerScope,
      };

      receiptRemovalRace.enabled = true;
      receiptRemovalRace.active = 0;
      receiptRemovalRace.maxActive = 0;
      const overlapping = await Promise.all([
        createProjectFolders({ homePath }).createFolder(request),
        createProjectFolders({ homePath }).createFolder(request),
      ]);
      receiptRemovalRace.enabled = false;
      expect(receiptRemovalRace.maxActive).toBe(1);
      expect(overlapping.every((result) => result.ok)).toBe(true);

      const retry = await createProjectFolders({ homePath }).createFolder(request);
      expect(retry).toMatchObject({ ok: true, status: 200, path: "code/new-project" });
    });

    it("reconciles overlapping idempotent mkdir requests", async () => {
      await mkdir(join(homePath, "code"), { recursive: true });
      const firstManager = createProjectFolders({ homePath });
      const secondManager = createProjectFolders({ homePath });
      const request = {
        name: "side-project",
        parent: "code",
        clientRequestId: "req_desktop_folder_overlap",
        ownerScope: { type: "user" as const, id: "user_123" },
      };

      const [first, second] = await Promise.all([
        firstManager.createFolder(request),
        secondManager.createFolder(request),
      ]);

      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
      if (!first.ok || !second.ok) throw new Error("expected idempotent folder creation");
      expect(first.path).toBe("code/side-project");
      expect(second.path).toBe(first.path);
    });

    it("allows a safe child beside a denied subtree", async () => {
      await mkdir(join(homePath, "data", "browser-profiles"), { recursive: true });
      const app = createWorkspaceRoutes({ homePath });

      const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "safe-project", parent: "data" }));

      expect(res.status).toBe(201);
      await expect(res.json()).resolves.toEqual({ path: "data/safe-project" });
    });

    it("still rejects a target inside the denied browser-profile subtree", async () => {
      await mkdir(join(homePath, "data", "browser-profiles"), { recursive: true });
      const app = createWorkspaceRoutes({ homePath });

      const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "nested", parent: "data/browser-profiles" }));

      expect(res.status).toBe(400);
    });

    it("returns 409 for an existing custom-parent folder", async () => {
      await mkdir(join(homePath, "code", "side-project"), { recursive: true });
      const app = createWorkspaceRoutes({ homePath });

      const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "side-project", parent: "code" }));

      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.error.code).toBe("folder_conflict");
    });

    it("treats an explicit projects parent like the default owner workspace root", async () => {
      const app = createWorkspaceRoutes({ homePath });

      const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "fresh-app", parent: "projects" }));

      expect(res.status).toBe(201);
      await expect(res.json()).resolves.toEqual({ path: "projects/fresh-app" });
    });

    it.each(["../outside", "/etc", "code/../../escape", "projects/foo", ".", "system", ".hermes", "agents", "data/browser-profiles"])(
      "rejects invalid or protected parents: %s",
      async (parent) => {
        const app = createWorkspaceRoutes({ homePath });

        const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "new-folder", parent }));

        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.code).toMatch(/^invalid_(request|parent)$/);
      },
    );

    it("rejects a missing parent", async () => {
      const app = createWorkspaceRoutes({ homePath });

      const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "new-folder", parent: "no-such-dir" }));

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("invalid_parent");
    });

    it("rejects a parent that is a file", async () => {
      await writeFile(join(homePath, "a-file"), "x");
      const app = createWorkspaceRoutes({ homePath });

      const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "new-folder", parent: "a-file" }));

      expect(res.status).toBe(400);
    });

    it("rejects a symlinked parent", async () => {
      await mkdir(join(homePath, "real-parent"), { recursive: true });
      await symlink(join(homePath, "real-parent"), join(homePath, "linked-parent"));
      const app = createWorkspaceRoutes({ homePath });

      const res = await app.request(jsonRequest("/api/projects/mkdir", { name: "new-folder", parent: "linked-parent" }));

      expect(res.status).toBe(400);
    });

    it.each(["Bad Name", "UPPER", "-lead", "under_score", "a".repeat(64)])(
      "rejects unsafe folder names: %s",
      async (name) => {
        const app = createWorkspaceRoutes({ homePath });

        const res = await app.request(jsonRequest("/api/projects/mkdir", { name }));

        expect(res.status).toBe(400);
      },
    );

    it("applies body limits", async () => {
      const app = createWorkspaceRoutes({ homePath });
      const res = await app.request(jsonRequest("/api/projects/mkdir", {
        name: "fresh-app",
        padding: "x".repeat(70 * 1024),
      }));

      expect(res.status).toBe(413);
    });
  });

  describe("project folders service", () => {
    it("rejects invalid folder names", async () => {
      const folders = createProjectFolders({ homePath });

      const result = await folders.createFolder({ name: "Bad Name" });

      expect(result).toEqual({
        ok: false,
        status: 400,
        error: { code: "invalid_folder_name", message: "Folder name is invalid" },
      });
    });

    it("is atomically exclusive for the default registry layout", async () => {
      const folders = createProjectFolders({ homePath });

      const first = await folders.createFolder({ name: "fresh-app" });
      const second = await folders.createFolder({ name: "fresh-app" });

      expect(first.ok).toBe(true);
      expect(second).toEqual({
        ok: false,
        status: 409,
        error: { code: "folder_conflict", message: "A folder with that name already exists" },
      });
    });
  });
});
