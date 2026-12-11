import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSenderPolicy } from "../../desktop/src/main/ipc/sender-policy";
import { registerLocalProjectCheckoutIpc } from "../../desktop/src/main/project-checkouts/register";

const gitBoundary = vi.hoisted(() => ({ pause: undefined as (() => Promise<void>) | undefined }));
vi.mock("../../desktop/src/main/project-checkouts/read-git", async (load) => {
  const actual = await load<typeof import("../../desktop/src/main/project-checkouts/read-git")>();
  return {
    ...actual,
    async readNativeCheckoutGit(...args: Parameters<typeof actual.readNativeCheckoutGit>) {
      const facts = await actual.readNativeCheckoutGit(...args);
      await gitBoundary.pause?.();
      return facts;
    },
  };
});

const exec = promisify(execFile);
const temporary: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "studio-project-ipc-"));
  temporary.push(root);
  const home = join(root, "home");
  const checkout = join(home, "work");
  await mkdir(checkout, { recursive: true });
  const id = "00000000-0000-4000-8000-000000000001";
  const profileId = vi.fn(async () => id);
  const settings = join(root, "state", `studio-projects-${id}.json`);
  const mainUrl = "http://localhost:3000/";
  const terminalUrl = "http://localhost:3000/terminal";
  const mainFrame = {};
  const terminalFrame = {};
  const contents = { isDestroyed: () => false, getURL: () => mainUrl, mainFrame };
  const terminalContents = { isDestroyed: () => false, getURL: () => terminalUrl, mainFrame: terminalFrame };
  const windowFor = (webContents: typeof contents) => ({ isDestroyed: () => false, webContents });
  const authorize = createSenderPolicy({ mainUrl, terminalUrl, mainWindow: () => windowFor(contents), terminalWindow: () => windowFor(terminalContents) });
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
  registerLocalProjectCheckoutIpc({ handle: (channel, handler) => { handlers.set(channel, handler); } }, {
    authorize, profileId, directory: join(root, "state"), home,
    listMachines: async () => [{ name: "ci", target: "ci", temporary: false, state: "needs_login" }],
  });
  const invoke = async (channel: string, payload: unknown, event: unknown = { sender: contents, senderFrame: mainFrame }) => (
    handlers.get(channel)!(event, payload)
  );
  return { invoke, home, checkout, root, profileId, settings, terminal: { sender: terminalContents, senderFrame: terminalFrame } };
}

afterEach(async () => {
  gitBoundary.pause = undefined;
  await Promise.all(temporary.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function initGit(cwd: string, branch: string) {
  await exec("git", ["init", "-b", branch], { cwd });
}

async function replaceDuringGitRead<T>(checkout: string, start: () => Promise<T>): Promise<T> {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  gitBoundary.pause = async () => {
    entered.resolve();
    await resume.promise;
  };
  const result = start();
  try {
    await entered.promise;
    await rename(checkout, `${checkout}-old`);
    await mkdir(checkout);
    await initGit(checkout, "replacement");
  } finally {
    gitBoundary.pause = undefined;
    resume.resolve();
  }
  return result;
}

describe("mounted account-free checkout IPC", () => {
  it("lists only a real Project after its checkout is accepted by the owner window", async () => {
    const { invoke, terminal } = await fixture();
    const list = () => invoke("studio:project-checkout-list", {});
    expect(await list()).toEqual({ status: "ok", result: { projects: [] } });
    const resolved = await invoke("studio:project-checkout-resolve", { computerId: "local", path: "work" }) as {
      result: { projectId: string; checkoutId: string };
    };
    const { projectId, checkoutId } = resolved.result;
    expect(await list()).toEqual({ status: "ok", result: { projects: [] } });
    expect(await invoke("studio:project-checkout-list", {}, terminal)).toEqual({ status: "error", code: "forbidden" });
    expect(await invoke("studio:project-checkout-opened", { projectId, checkoutId, computerId: "ssh:ci" }))
      .toEqual({ status: "error", code: "wrong_target" });
    expect(await list()).toEqual({ status: "ok", result: { projects: [] } });
    await invoke("studio:project-checkout-opened", { projectId, checkoutId, computerId: "local" });
    expect(await list()).toEqual({ status: "ok", result: { projects: [{ projectId, name: "work", homeComputerId: "local" }] } });
  });

  it("uses the verified local folder for one checkout and sets home only after accepted open", async () => {
    const { invoke, checkout } = await fixture();
    const resolved = await invoke("studio:project-checkout-resolve", { computerId: "local", path: "work" });
    expect(resolved).toMatchObject({ status: "ok", result: { computerId: "local", path: checkout } });
    expect(await invoke("studio:project-checkout-resolve", { computerId: "local", path: checkout })).toEqual(resolved);
    const { projectId, checkoutId } = (resolved as { result: { projectId: string; checkoutId: string } }).result;
    expect(await invoke("studio:project-checkout-read", { projectId })).toMatchObject({
      status: "ok", result: {
        projectId, homeComputerId: null, checkouts: [{ checkoutId, path: checkout }],
        targets: expect.arrayContaining([{ computerId: "ssh:ci", state: { status: "auth_required", kind: "computer_ssh" } }]),
      },
    });
    expect(await invoke("studio:project-checkout-opened", { projectId, checkoutId, computerId: "local" })).toEqual({
      status: "ok", result: { projectId, homeComputerId: "local" },
    });
  });

  it("declines the terminal window, a symlink outside home and a missing SSH authority", async () => {
    const { invoke, home, checkout, root, profileId, terminal } = await fixture();
    expect(await invoke("studio:project-checkout-resolve", { computerId: "local", path: checkout }, terminal))
      .toEqual({ status: "error", code: "forbidden" });
    expect(profileId).not.toHaveBeenCalled();
    const outside = join(root, "outside");
    await mkdir(outside);
    await symlink(outside, join(home, "escaped"));
    expect(await invoke("studio:project-checkout-resolve", { computerId: "local", path: "escaped" }))
      .toEqual({ status: "error", code: "invalid_destination" });
    expect(await invoke("studio:project-checkout-resolve", { computerId: "ssh:ci", path: checkout }))
      .toEqual({ status: "error", code: "unavailable" });
  });

  it("does not register a replacement at the same path during Git readback", async () => {
    const { invoke, checkout, settings } = await fixture();
    await initGit(checkout, "original");
    const result = await replaceDuringGitRead(checkout, () => (
      invoke("studio:project-checkout-resolve", { computerId: "local", path: checkout })
    ));
    expect(result).toEqual({ status: "error", code: "wrong_target" });
    await expect(readFile(settings, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("leaves home unset if the accepted checkout is replaced during first-open verification", async () => {
    const { invoke, checkout } = await fixture();
    await initGit(checkout, "original");
    const initial = await invoke("studio:project-checkout-resolve", { computerId: "local", path: checkout }) as {
      result: { checkoutId: string; projectId: string };
    };
    const { checkoutId, projectId } = initial.result;
    const result = await replaceDuringGitRead(checkout, () => (
      invoke("studio:project-checkout-opened", { projectId, checkoutId, computerId: "local" })
    ));
    expect(result).toEqual({ status: "error", code: "wrong_target" });
    expect(await invoke("studio:project-checkout-read", { projectId })).toMatchObject({
      status: "ok", result: { projectId, homeComputerId: null },
    });
  });

  it("keeps the saved home but marks it unavailable when its verified checkout is gone", async () => {
    const { invoke, checkout } = await fixture();
    await initGit(checkout, "original");
    const initial = await invoke("studio:project-checkout-resolve", { computerId: "local", path: checkout }) as {
      result: { checkoutId: string; projectId: string };
    };
    const { checkoutId, projectId } = initial.result;
    await invoke("studio:project-checkout-opened", { projectId, checkoutId, computerId: "local" });
    await rename(join(checkout, ".git"), join(checkout, ".git-old"));
    await initGit(checkout, "replacement");
    expect(await invoke("studio:project-checkout-read", { projectId })).toMatchObject({
      status: "ok", result: { homeComputerId: "local", homeState: "unavailable", checkouts: [
        { checkoutId, git: { status: "unavailable" } },
      ], targets: [{ computerId: "local", state: { status: "unavailable" } }, expect.anything()] },
    });
  });
});
