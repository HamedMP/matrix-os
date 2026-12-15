import { expect, it, vi } from "vitest";
import { INVOKE_CHANNELS } from "@desktop/shared/ipc-contract";
import { windowMayInvoke } from "@desktop/shared/terminal-window";

import { promisify } from "node:util";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSenderPolicy } from "@desktop/main/ipc/sender-policy";
import { registerStudioDeviceIdentityIpc } from "@desktop/main/ipc/studio-device-identity";
import { createLocalStore } from "@desktop/main/persistence/local-store";
import { registerLocalStudioProjectIpc } from "@desktop/main/project-checkouts/register";
import type { StudioResolvedProjectCheckout } from "@matrix-os/contracts/studio";

const subprocess = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const run = promisify(actual.execFile);
  const mock = vi.fn(actual.execFile);
  Object.defineProperty(mock, promisify.custom, { value: (...args: Parameters<typeof run>) => {
    subprocess.run(args[0]);
    return run(...args);
  } });
  return { ...actual, execFile: mock };
});

const channels = ["studio:device-id", "studio:list-folders", "studio:project-checkout-list", "studio:project-checkout-read",
  "studio:project-checkout-resolve", "studio:project-checkout-opened"];

it("exposes the checked Local Project workflow only to the main renderer", () => {
  expect(Object.keys(INVOKE_CHANNELS)).toEqual(expect.arrayContaining(channels));
  for (const channel of channels) {
    expect(windowMayInvoke("main", channel)).toBe(true);
    expect(windowMayInvoke("terminal", channel)).toBe(false);
  }
  expect(Object.keys(INVOKE_CHANNELS)).not.toContain("studio:project-checkout-clone");
  expect(Object.keys(INVOKE_CHANNELS)).not.toContain("studio:ssh-folder-inventory");
});

async function withInstallation(run: (fixture: Awaited<ReturnType<typeof mountInstallation>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "matrix-main-local-project-"));
  try { await run(await mountInstallation(root)); }
  finally { await rm(root, { force: true, recursive: true }); }
}

async function mountInstallation(root: string) {
  const home = join(root, "home");
  const directory = join(home, "private-profile");
  const repo = join(home, "chosen-checkout");
  const outside = join(root, "external");
  await Promise.all([mkdir(directory, { recursive: true }), mkdir(repo, { recursive: true }), mkdir(outside, { recursive: true }),
    mkdir(join(home, ".ssh"), { recursive: true })]);
  await writeFile(join(home, "notes.txt"), "fixture");
  await symlink(outside, join(home, "linked"), "dir");
  execFileSync("git", ["init", "-qb", "verified-main"], { cwd: repo, timeout: 5000 });
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "Initial", "--allow-empty"], {
    cwd: repo, timeout: 5000,
  });

  type Handler = (event: unknown, payload: unknown) => Promise<unknown>;
  const handlers = new Map<string, Handler>();
  const ipc = { handle: (name: string, handler: Handler) => { handlers.set(name, handler); } };
  const trusted = "file:///main/index.html";
  const terminal = "file:///main/index.html?window=terminal";
  const contents = (url: string) => ({ isDestroyed: () => false, getURL: () => url, mainFrame: {} });
  const mainContents = contents(trusted);
  const terminalContents = contents(terminal);
  const win = (webContents: typeof mainContents) => ({ isDestroyed: () => false, webContents });
  const authorize = createSenderPolicy({ mainWindow: () => win(mainContents), terminalWindow: () => win(terminalContents), mainUrl: trusted, terminalUrl: terminal });
  const main = () => ({ sender: mainContents, senderFrame: mainContents.mainFrame });
  const standalone = { sender: terminalContents, senderFrame: terminalContents.mainFrame };
  const subframe = { sender: mainContents, senderFrame: {} };
  let profileHold: { count: number; reached: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | null = null;

  function restart() {
    handlers.clear();
    const store = createLocalStore({ dir: directory });
    registerStudioDeviceIdentityIpc(ipc, store, authorize);
    registerLocalStudioProjectIpc(ipc, { directory, home, authorize, async profileId() {
      if (profileHold && --profileHold.count === 0) {
        profileHold.reached.resolve();
        await profileHold.release.promise;
      }
      return store.getStudioDeviceId();
    } });
  }
  restart();
  const invoke = async (channel: string, body: unknown, sender = main()) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`Missing registered handler ${channel}`);
    return handler(sender, body);
  };
  const list = (path = "") => invoke("studio:list-folders", { computerId: "local", path, includeHidden: true });
  const projects = () => invoke("studio:project-checkout-list", {});
  const resolve = async (path: string) => {
    const result = await invoke("studio:project-checkout-resolve", { computerId: "local", path });
    expect(result).toMatchObject({ status: "ok" });
    return (result as { result: StudioResolvedProjectCheckout }).result;
  };
  const open = ({ projectId, checkoutId, computerId }: StudioResolvedProjectCheckout) =>
    invoke("studio:project-checkout-opened", { projectId, checkoutId, computerId });
  return { home, directory, repo, outside, restart, invoke, list, projects, resolve, open, standalone, subframe,
    retireSender: () => { mainContents.mainFrame = {}; },
    holdWrite() {
      const reached = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      profileHold = { count: 3, reached, release };
      return { reached: reached.promise, resume: () => { release.resolve(); profileHold = null; } };
    },
  };
}

it("lists and accepts the physically verified Local checkout only after the explicit Home receipt", async () => {
  await withInstallation(async ({ repo, directory, list, projects, resolve, open, invoke, restart }) => {
    const originalDeviceId = "2e4a4b67-2c17-4820-83dd-db7f8601340f";
    await expect(invoke("studio:device-id", { legacyDeviceId: originalDeviceId })).resolves.toEqual({ deviceId: originalDeviceId });
    await expect(list()).resolves.toEqual({ status: "ok", computerId: "local", path: "", truncated: false, entries: [
      { name: "chosen-checkout", isDir: true, isGitRepo: true, branch: "verified-main" },
      { name: "notes.txt", isDir: false, isGitRepo: false },
    ] });
    const checkout = await resolve("chosen-checkout");
    expect(checkout.path).toBe(await realpath(repo));
    expect(await resolve(repo)).toEqual(checkout);
    expect(await projects()).toEqual({ status: "ok", result: { projects: [] } });
    await expect(invoke("studio:project-checkout-read", { projectId: checkout.projectId })).resolves.toMatchObject({
      status: "ok", result: { homeState: "unset", checkouts: [{ ...checkout, git: { branch: "verified-main" } }] },
    });
    await expect(open(checkout)).resolves.toEqual({ status: "ok", result: { projectId: checkout.projectId, homeComputerId: "local" } });
    restart();
    await expect(invoke("studio:device-id", {})).resolves.toEqual({ deviceId: originalDeviceId });
    await expect(projects()).resolves.toEqual({ status: "ok", result: { projects: [
      { projectId: checkout.projectId, name: "chosen-checkout", homeComputerId: "local" },
    ] } });
    const saved = await readFile(join(directory, `studio-projects-${originalDeviceId}.json`), "utf8");
    expect(JSON.parse(saved).attempts).toEqual([]);
  });
});

it("blocks non-main senders, files, protected folders, links and remote checkout targets", async () => {
  await withInstallation(async ({ invoke, list, outside, subframe, standalone }) => {
    await expect(invoke("studio:list-folders", { computerId: "local", path: "" }, standalone)).rejects.toThrow("invalid request");
    await expect(invoke("studio:project-checkout-list", {}, subframe)).resolves.toEqual({ status: "error", code: "forbidden" });
    await expect(list("notes.txt")).resolves.toMatchObject({ status: "error", code: "not_directory" });
    await expect(list("linked")).resolves.toMatchObject({ status: "error", code: "invalid_path" });
    await expect(list("../external")).resolves.toMatchObject({ status: "error", code: "invalid_path" });
    for (const path of [".ssh", "private-profile"]) {
      await expect(list(path)).resolves.toMatchObject({ status: "error", code: "forbidden" });
      await expect(invoke("studio:project-checkout-resolve", { computerId: "local", path })).resolves.toMatchObject({ status: "error", code: "forbidden" });
    }
    for (const path of [outside, "linked", "notes.txt"]) {
      await expect(invoke("studio:project-checkout-resolve", { computerId: "local", path })).resolves.toMatchObject({ status: "error", code: "invalid_destination" });
    }
    await expect(invoke("studio:project-checkout-resolve", { computerId: "ssh:ci", path: "chosen-checkout" }))
      .resolves.toEqual({ status: "error", code: "wrong_target" });
  });
});

it("refuses a replaced path and withholds Home when the invoking frame retires during commit", async () => {
  await withInstallation(async ({ repo, home, resolve, projects, open, retireSender, holdWrite }) => {
    const original = await resolve("chosen-checkout");
    await rename(repo, join(home, "retired"));
    await mkdir(repo);
    await expect(open(original)).resolves.toEqual({ status: "error", code: "wrong_target" });
    const checkout = await resolve("retired");
    const hold = holdWrite();
    const pending = open(checkout);
    try {
      await hold.reached;
      retireSender();
    } finally { hold.resume(); }
    await expect(pending).resolves.toEqual({ status: "error", code: "forbidden" });
    await expect(projects()).resolves.toEqual({ status: "ok", result: { projects: [] } });
    await expect(open(checkout)).resolves.toMatchObject({ status: "ok" });
  });
});

it("rechecks the physical checkout after a deferred profile check and before recording Home", async () => {
  await withInstallation(async ({ repo, home, resolve, projects, open, holdWrite }) => {
    const checkout = await resolve("chosen-checkout");
    const hold = holdWrite();
    const pending = open(checkout);
    try {
      await hold.reached;
      await rename(repo, join(home, "retired-during-commit"));
      await mkdir(repo);
    } finally { hold.resume(); }
    await expect(pending).resolves.toEqual({ status: "error", code: "wrong_target" });
    await expect(projects()).resolves.toEqual({ status: "ok", result: { projects: [] } });
  });
});

it("reads the verified Git branch without starting a subprocess or following protected Git metadata", async () => {
  await withInstallation(async ({ home, repo, resolve, invoke }) => {
    subprocess.run.mockClear();
    const checkout = await resolve("chosen-checkout");
    expect(subprocess.run).not.toHaveBeenCalled();
    await expect(invoke("studio:project-checkout-read", { projectId: checkout.projectId })).resolves.toMatchObject({ status: "ok",
      result: { checkouts: [{ git: { branch: "verified-main", status: "unavailable", ahead: null, behind: null } }] } });
    const protectedRepository = join(home, ".ssh", "internal");
    execFileSync("git", ["clone", "--quiet", "--no-hardlinks", repo, protectedRepository], { timeout: 5000 });
    await mkdir(join(home, "unverified"));
    await writeFile(join(home, "unverified", ".git"), `gitdir: ${join(protectedRepository, ".git")}\n`);
    await expect(invoke("studio:project-checkout-resolve", { computerId: "local", path: "unverified" }))
      .resolves.toEqual({ status: "error", code: "forbidden" });
    expect(subprocess.run).not.toHaveBeenCalled();
  });
});

it("joins a verified linked worktree to its original Local Project without launching Git on readback", async () => {
  await withInstallation(async ({ home, repo, resolve, invoke }) => {
    execFileSync("git", ["worktree", "add", "-qb", "second-checkout", join(home, "linked-worktree")], { cwd: repo, timeout: 5000 });
    subprocess.run.mockClear();
    const original = await resolve("chosen-checkout");
    const linked = await resolve("linked-worktree");
    expect(linked.projectId).toBe(original.projectId);
    expect(linked.checkoutId).not.toBe(original.checkoutId);
    await expect(invoke("studio:project-checkout-read", { projectId: original.projectId })).resolves.toMatchObject({ status: "ok",
      result: { checkouts: [
        { checkoutId: original.checkoutId, git: { status: "unavailable", branch: "verified-main" } },
        { checkoutId: linked.checkoutId, git: { status: "unavailable", branch: "second-checkout" } },
      ] },
    });
    expect(subprocess.run).not.toHaveBeenCalled();
  });
});
