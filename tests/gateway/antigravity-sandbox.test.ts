import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile, lstat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  antigravitySandboxArgs,
  prepareAntigravitySandbox,
  resolveAntigravityBubblewrap,
  type AntigravitySandboxFs,
} from "../../packages/gateway/src/coding-agents/antigravity-sandbox.js";

const temps: string[] = [];
afterEach(async () => {
  for (const path of temps.splice(0)) await rm(path, { recursive: true, force: true });
});

const HOME = "/home/matrix/home";
const WORKSPACE = "/home/matrix/home/projects/repo";
const AGY = "/opt/matrix/runtime/node/bin/agy";
const STATE = `${HOME}/.gemini/antigravity-cli`;

describe("antigravitySandboxArgs", () => {
  it("builds a read-only workspace with only agy's own state writable", () => {
    const args = antigravitySandboxArgs({
      home: HOME, workspace: WORKSPACE, executable: AGY,
      system: [{ path: "/bin", symlink: "usr/bin" }, { path: "/lib", symlink: "usr/lib" }, { path: "/lib64" }],
      masked: ["/etc/matrix"],
    });

    expect(args).toEqual([
      "--unshare-all", "--unshare-user", "--share-net", "--disable-userns", "--new-session", "--die-with-parent",
      "--clearenv",
      "--setenv", "HOME", HOME,
      "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin",
      "--setenv", "LANG", "C.UTF-8",
      "--setenv", "NO_COLOR", "1",
      "--setenv", "TERM", "dumb",
      "--setenv", "TMPDIR", "/tmp",
      "--ro-bind", "/usr", "/usr",
      "--symlink", "usr/bin", "/bin",
      "--symlink", "usr/lib", "/lib",
      "--ro-bind", "/lib64", "/lib64",
      "--ro-bind", "/etc", "/etc",
      "--tmpfs", "/etc/matrix",
      "--ro-bind-try", "/run/systemd/resolve", "/run/systemd/resolve",
      "--dev", "/dev",
      "--proc", "/proc",
      "--size", String(256 * 1024 * 1024), "--tmpfs", "/tmp",
      "--ro-bind", AGY, AGY,
      "--ro-bind", WORKSPACE, WORKSPACE,
      "--bind", STATE, STATE,
      "--ro-bind", `${STATE}/settings.json`, `${STATE}/settings.json`,
      "--ro-bind", `${STATE}/bin`, `${STATE}/bin`,
      "--ro-bind", `${STATE}/updater`, `${STATE}/updater`,
      "--ro-bind", `${STATE}/builtin`, `${STATE}/builtin`,
      "--ro-bind-try", `${HOME}/.config/antigravity`, `${HOME}/.config/antigravity`,
      "--chdir", WORKSPACE,
      "--", AGY, "acp",
    ]);
    // The host root, the owner's whole home, and agy's other config are never bound writable.
    const writable = args.flatMap((arg, index) => arg === "--bind" ? [args[index + 1]] : []);
    expect(writable).toEqual([STATE]);
    expect(args).not.toContain("/");
  });

  it("binds the workspace read-only even when it is the owner home itself", () => {
    const args = antigravitySandboxArgs({ home: HOME, workspace: HOME, executable: AGY, system: [], masked: [] });
    const workspaceBind = args.findIndex((arg, index) => arg === "--ro-bind" && args[index + 1] === HOME && args[index + 2] === HOME);
    expect(workspaceBind).toBeGreaterThan(0);
    // The state bind comes after the workspace bind, so it is the only writable path inside it.
    expect(args.indexOf("--bind")).toBeGreaterThan(workspaceBind);
  });
});

function fakeFs(entries: Record<string, { type: "file" | "dir" | "link"; uid?: number; mode?: number; target?: string }>): AntigravitySandboxFs {
  const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  return {
    async lstat(path) {
      const entry = entries[path];
      if (!entry) throw missing();
      return {
        isFile: () => entry.type === "file", isDirectory: () => entry.type === "dir", isSymbolicLink: () => entry.type === "link",
        uid: entry.uid ?? 0, mode: entry.mode ?? 0o755,
      };
    },
    async realpath(path) {
      if (!entries[path]) throw missing();
      return path;
    },
    async readlink(path) { return entries[path]?.target ?? ""; },
    async access(path) { if (!entries[path] || entries[path]!.type !== "file") throw missing(); },
  };
}
const ROOT_DIRS = { "/": { type: "dir" as const }, "/usr": { type: "dir" as const }, "/usr/local": { type: "dir" as const },
  "/usr/local/libexec": { type: "dir" as const }, "/usr/local/libexec/matrix-sandbox": { type: "dir" as const }, "/usr/bin": { type: "dir" as const } };

describe("resolveAntigravityBubblewrap", () => {
  it("prefers the Matrix copy and falls back to the system bubblewrap", async () => {
    expect(await resolveAntigravityBubblewrap(fakeFs({ ...ROOT_DIRS,
      "/usr/local/libexec/matrix-sandbox/bwrap": { type: "file" }, "/usr/bin/bwrap": { type: "file" } })))
      .toBe("/usr/local/libexec/matrix-sandbox/bwrap");
    expect(await resolveAntigravityBubblewrap(fakeFs({ ...ROOT_DIRS, "/usr/bin/bwrap": { type: "file" } }))).toBe("/usr/bin/bwrap");
  });

  it.each([
    ["missing", {}],
    ["owned by the owner", { "/usr/bin/bwrap": { type: "file" as const, uid: 1000 } }],
    ["group-writable", { "/usr/bin/bwrap": { type: "file" as const, mode: 0o775 } }],
    ["in a writable directory", { "/usr/bin/bwrap": { type: "file" as const }, "/usr/bin": { type: "dir" as const, mode: 0o777 } }],
  ])("refuses a bubblewrap that is %s", async (_label, entries) => {
    expect(await resolveAntigravityBubblewrap(fakeFs({ ...ROOT_DIRS, ...entries }))).toBeUndefined();
  });
});

async function ownerHome() {
  const home = await mkdtemp(join(tmpdir(), "agy-sandbox-home-"));
  temps.push(home);
  await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  await mkdir(join(home, "projects", "repo"), { recursive: true });
  const agy = join(home, ".local", "bin", "agy");
  await mkdir(join(home, ".local", "bin"), { recursive: true });
  await writeFile(agy, "#!/bin/sh\n");
  await chmod(agy, 0o755);
  return { home, agy };
}

describe("prepareAntigravitySandbox", () => {
  it("resolves real paths and returns the confined launch", async () => {
    const { home, agy } = await ownerHome();
    await symlink(join(home, "projects", "repo"), join(home, "repo-link"));
    const prepared = await prepareAntigravitySandbox({ homePath: home, workspace: join(home, "repo-link"), executable: agy });
    expect(prepared).toMatchObject({ ok: true, workspace: join(home, "projects", "repo") });
    if (!prepared.ok) return;
    expect(prepared.args.slice(-3)).toEqual(["--", agy, "acp"]);
    expect(prepared.args).toContain(join(home, ".gemini", "antigravity-cli"));
  });

  it.each([
    ["outside the owner home", async (home: string) => {
      const outside = await mkdtemp(join(tmpdir(), "agy-outside-")); temps.push(outside); return outside;
    }],
    ["a symlink that escapes the owner home", async (home: string) => {
      const outside = await mkdtemp(join(tmpdir(), "agy-outside-")); temps.push(outside);
      await symlink(outside, join(home, "escape")); return join(home, "escape");
    }],
    ["agy's own writable state", async (home: string) => join(home, ".gemini", "antigravity-cli")],
    ["inside agy's configuration", async (home: string) => { await mkdir(join(home, ".gemini", "config"), { recursive: true }); return join(home, ".gemini", "config"); }],
    ["missing", async (home: string) => join(home, "missing")],
  ])("refuses a workspace %s", async (_label, workspaceFor) => {
    const { home, agy } = await ownerHome();
    expect(await prepareAntigravitySandbox({ homePath: home, workspace: await workspaceFor(home), executable: agy }))
      .toEqual({ ok: false, reason: "workspace" });
  });

  // Fault: an unscoped Chat used the owner home as its workspace, so a read-only
  // mount still exposed every credential beneath it (including the local terminal token).
  it.each([
    ["the owner home itself", (home: string) => home],
    ["a hidden directory in the owner home", (home: string) => join(home, ".cache")],
    ["a folder inside a hidden directory", (home: string) => join(home, ".config", "tool")],
  ])("refuses %s as a workspace", async (_label, workspaceFor) => {
    const { home, agy } = await ownerHome();
    await mkdir(join(home, ".cache"), { recursive: true });
    await mkdir(join(home, ".config", "tool"), { recursive: true });
    expect(await prepareAntigravitySandbox({ homePath: home, workspace: workspaceFor(home), executable: agy }))
      .toEqual({ ok: false, reason: "home" });
  });

  // Fault: absent protected children were skipped by --ro-bind-try under a writable
  // parent, so a turn could create agy's settings or executables on the host.
  it("reserves missing protected state paths and binds every one read-only", async () => {
    const { home, agy } = await ownerHome();
    const state = join(home, ".gemini", "antigravity-cli");
    await writeFile(join(state, "settings.json"), '{"colorScheme":"dark"}\n');
    const prepared = await prepareAntigravitySandbox({ homePath: home, workspace: join(home, "projects", "repo"), executable: agy });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    for (const name of ["settings.json", "bin", "updater", "builtin"]) {
      const target = join(state, name);
      const at = prepared.args.findIndex((arg, index) => arg === "--ro-bind" && prepared.args[index + 1] === target && prepared.args[index + 2] === target);
      expect(at, name).toBeGreaterThan(prepared.args.indexOf("--bind"));
    }
    const optional = prepared.args.flatMap((arg, index) => arg === "--ro-bind-try" ? [prepared.args[index + 1]] : []);
    expect(optional.filter(path => path?.startsWith(state))).toEqual([]);
    expect(await readFile(join(state, "settings.json"), "utf8")).toBe('{"colorScheme":"dark"}\n');
    for (const name of ["bin", "updater", "builtin"]) expect((await lstat(join(state, name))).isDirectory()).toBe(true);
  });

  it("refuses a protected state path that is a symlink", async () => {
    const { home, agy } = await ownerHome();
    await symlink(join(home, "projects"), join(home, ".gemini", "antigravity-cli", "bin"));
    expect(await prepareAntigravitySandbox({ homePath: home, workspace: join(home, "projects", "repo"), executable: agy }))
      .toEqual({ ok: false, reason: "state" });
  });

  it("refuses to start before agy has its own state directory, or when it is a symlink", async () => {
    const { home, agy } = await ownerHome();
    await rm(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    const input = { homePath: home, workspace: join(home, "projects", "repo"), executable: agy };
    expect(await prepareAntigravitySandbox(input)).toEqual({ ok: false, reason: "state" });
    await symlink(join(home, "projects"), join(home, ".gemini", "antigravity-cli"));
    expect(await prepareAntigravitySandbox(input)).toEqual({ ok: false, reason: "state" });
  });
});

/**
 * Opt-in proof against the real bubblewrap on this host: a process inside the
 * confined launch cannot change the workspace, while agy's state stays writable.
 */
describe.skipIf(process.env.MATRIX_ANTIGRAVITY_LIVE !== "1")("Antigravity sandbox live (real bubblewrap)", () => {
  it("leaves the workspace unchanged when the confined process tries to edit it", async () => {
    const bubblewrap = await resolveAntigravityBubblewrap();
    expect(bubblewrap).toBeDefined();
    // The workspace must sit inside the owner home, so use a disposable directory there.
    const home = await mkdtemp(join(homedir(), ".matrix-agy-sandbox-live-"));
    temps.push(home);
    const workspace = join(home, "repo");
    await mkdir(workspace, { recursive: true });
    await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    await writeFile(join(workspace, "note.txt"), "hello\n");
    const prepared = await prepareAntigravitySandbox({ homePath: home, workspace, executable: "/usr/bin/sh" });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const args = [...prepared.args.slice(0, -1), "-c",
      "echo world >> note.txt; touch created.txt; echo state > \"$HOME/.gemini/antigravity-cli/probe\"; echo done"];
    const result = spawnSync(bubblewrap!, args, { cwd: workspace, env: {}, encoding: "utf8", timeout: 10_000 });

    expect(result.stdout.trim()).toBe("done");
    expect(result.stderr).toMatch(/Read-only file system/);
    expect(await readFile(join(workspace, "note.txt"), "utf8")).toBe("hello\n");
    await expect(readFile(join(workspace, "created.txt"))).rejects.toThrow();
    expect(await readFile(join(home, ".gemini", "antigravity-cli", "probe"), "utf8")).toBe("state\n");
  });
});
