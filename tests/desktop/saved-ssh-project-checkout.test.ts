import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { StudioProjectCheckoutError, type StudioProjectCheckoutErrorCode } from "@matrix-os/contracts/studio";
import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod/v4";
import { createSenderPolicy } from "../../desktop/src/main/ipc/sender-policy.js";
import type { SavedSshReadSession } from "../../desktop/src/main/local-terminals/saved-ssh-read.js";
import { registerLocalProjectCheckoutIpc } from "../../desktop/src/main/project-checkouts/register.js";
import { STUDIO_PROJECT_CHECKOUT_INVOKE as contract } from "../../desktop/src/shared/project-checkout-ipc.js";

const exec = promisify(execFile);
const roots: string[] = [];
const selected = "ssh:ci";
const other = "ssh:build";
const path = "work/same-name";

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "matrix-saved-ssh-project-"));
  roots.push(root);
  const profile = "00000000-0000-4000-8000-000000000001";
  const state = [
    { computerId: selected, root: join(root, "ci"), branch: "topic-ci", authorityId: "authority-ci", bindingId: "binding-ci" },
    { computerId: other, root: join(root, "build"), branch: "topic-build", authorityId: "authority-build", bindingId: "binding-build" },
  ];
  for (const machine of state) {
    const checkout = join(machine.root, path);
    await mkdir(checkout, { recursive: true });
    await exec("/usr/bin/git", ["init", "--quiet", "-b", machine.branch, checkout], { timeout: 5_000 });
  }
  await writeFile(join(state[0]!.root, path, "change.txt"), "owner fixture");
  let afterRun: (() => void) | undefined;
  let afterBinding: (() => void) | undefined;
  let commands = 0;
  async function withSavedSshRead<T>(computerId: string, read: (session: SavedSshReadSession) => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const machine = state.find((item) => item.computerId === computerId);
    if (!machine) throw new Error("Unbound fixture target");
    const { authorityId, bindingId } = machine;
    let inspected = false;
    const result = await read({ authorityId, bindingId, async run([command, ...args]) {
      inspected = true;
      commands++;
      const options = { env: { PATH: "/usr/bin:/bin", HOME: machine.root }, timeout: 5_000, encoding: "buffer" as const, signal };
      let reply;
      try {
        const { stdout } = await exec(command!, args, options);
        reply = { code: 0, stdout: stdout.toString("base64"), timed_out: false, truncated: false };
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || typeof error.code !== "number") throw error;
        reply = { code: error.code, stdout: "", timed_out: false, truncated: false };
      }
      const change = afterRun;
      afterRun = undefined;
      change?.();
      return reply;
    } });
    if (!inspected) {
      const change = afterBinding;
      afterBinding = undefined;
      change?.();
    }
    return result;
  }
  const mainUrl = "http://localhost:3000/";
  const mainFrame = {};
  const sender = { isDestroyed: () => false, getURL: () => mainUrl, mainFrame };
  const authorize = createSenderPolicy({
    mainUrl, mainWindow: () => ({ isDestroyed: () => false, webContents: sender }),
    terminalUrl: `${mainUrl}terminal`, terminalWindow: () => null,
  });
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
  const options = {
    authorize, directory: join(root, "store"), home: root, profileId: async () => profile, withSavedSshRead,
    listMachines: async () => state.map(({ computerId }) => ({
      name: computerId.slice(4), target: computerId, temporary: false, state: "connected" as const,
    })),
  };
  registerLocalProjectCheckoutIpc({ handle: (channel, handler) => { handlers.set(channel, handler); } }, options);
  async function invoke<T>(channel: keyof typeof contract, input: unknown, response: z.ZodType<
    { status: "ok"; result: T } | { status: "error"; code: StudioProjectCheckoutErrorCode }
  >) {
    const reply = response.parse(await handlers.get(channel)!({ sender, senderFrame: mainFrame }, input));
    if (reply.status === "error") throw new StudioProjectCheckoutError(reply.code);
    return reply.result;
  }
  const port = {
    resolveProjectCheckout: (input: unknown) => invoke("studio:project-checkout-resolve", input, contract["studio:project-checkout-resolve"].response),
    readProject: (projectId: string, expectedBinding?: { computerId: string; bindingId: string }) => invoke(
      "studio:project-checkout-read", { projectId, ...(expectedBinding ? { expectedBinding } : {}) }, contract["studio:project-checkout-read"].response,
    ),
    recordCheckoutOpened: (input: unknown) => invoke("studio:project-checkout-opened", input, contract["studio:project-checkout-opened"].response),
    listProjects: () => invoke("studio:project-checkout-list", {}, contract["studio:project-checkout-list"].response),
  };
  return {
    port, state, commands: () => commands,
    afterNextCommand: (change: () => void) => { afterRun = change; },
    afterNextBinding: (change: () => void) => { afterBinding = change; },
  };
}

describe("saved SSH Project checkout binding", () => {
  it("keeps independent exact checkouts, preserves Home across reconnect and rejects another enrollment", async () => {
    const { port, state } = await fixture();
    const a = await port.resolveProjectCheckout({ computerId: selected, path });
    const b = await port.resolveProjectCheckout({ computerId: other, path });
    expect(await port.resolveProjectCheckout({ computerId: selected, path })).toEqual(a);
    expect(a.path).toBe(path);
    expect(b.path).toBe(path);
    expect(b.checkoutId).not.toBe(a.checkoutId);
    expect((await port.readProject(a.projectId)).checkouts).toMatchObject([{ ...a, git: { branch: "topic-ci", status: "unavailable" } }]);
    expect((await port.readProject(b.projectId)).checkouts).toMatchObject([{ ...b, git: { branch: "topic-build", status: "unavailable" } }]);
    expect(await port.listProjects()).toEqual({ projects: [] });
    expect(await port.recordCheckoutOpened({ projectId: a.projectId, computerId: a.computerId, checkoutId: a.checkoutId }))
      .toEqual({ projectId: a.projectId, homeComputerId: selected });
    state[0]!.bindingId = "reconnected-ci";
    expect(await port.resolveProjectCheckout({ computerId: selected, path })).toEqual(a);
    expect((await port.readProject(a.projectId)).homeState).toBe("ready");
    state[0]!.authorityId = "replacement-ci";
    expect((await port.readProject(a.projectId)).homeState).toBe("unavailable");
    expect(await port.listProjects()).toMatchObject({ projects: [{ projectId: a.projectId, homeComputerId: selected }] });
  });

  it("refuses an alias and a retired binding before accepting a checkout or Home", async () => {
    const { port, state, commands, afterNextCommand } = await fixture();
    const machine = state[0]!;
    await symlink(join(machine.root, path), join(machine.root, "alias"), "dir");
    await expect(port.resolveProjectCheckout({ computerId: selected, path: "alias" })).rejects.toMatchObject({ code: "forbidden" });
    const before = commands();
    afterNextCommand(() => { machine.bindingId = "reconnected-ci"; });
    await expect(port.resolveProjectCheckout({ computerId: selected, path })).rejects.toMatchObject({ code: "wrong_target" });
    expect(commands()).toBe(before + 1);
    expect(await port.listProjects()).toEqual({ projects: [] });

    const ready = await port.resolveProjectCheckout({ computerId: selected, path });
    const folder = join(machine.root, path);
    await rename(folder, join(machine.root, "previous"));
    await mkdir(folder);
    await expect(port.recordCheckoutOpened({
      projectId: ready.projectId, computerId: ready.computerId, checkoutId: ready.checkoutId,
    })).rejects.toMatchObject({ code: "wrong_target" });
    expect(await port.listProjects()).toEqual({ projects: [] });
  });

  it("fences resolve, catalog read and accepted Home to the same browser lease", async () => {
    const { port, state, commands } = await fixture();
    const machine = state[0]!;
    const checkout = await port.resolveProjectCheckout({ computerId: selected, path });
    const { projectId, checkoutId, computerId } = checkout;
    const expectedBinding = { computerId, bindingId: machine.bindingId };
    machine.bindingId = "reconnected-ci";
    const before = commands();
    await expect(port.resolveProjectCheckout({ computerId, path, expectedBinding })).rejects.toMatchObject({ code: "wrong_target" });
    await expect(port.readProject(projectId, expectedBinding)).rejects.toMatchObject({ code: "wrong_target" });
    await expect(port.recordCheckoutOpened({ projectId, checkoutId, computerId, expectedBinding }))
      .rejects.toMatchObject({ code: "wrong_target" });
    expect(commands()).toBe(before);
    expect(await port.listProjects()).toEqual({ projects: [] });

    const renewedBinding = { computerId, bindingId: machine.bindingId };
    expect(await port.resolveProjectCheckout({ computerId, path, expectedBinding: renewedBinding })).toEqual(checkout);
    expect((await port.readProject(projectId, renewedBinding)).checkouts).toMatchObject([checkout]);
    expect(await port.recordCheckoutOpened({ projectId, checkoutId, computerId, expectedBinding: renewedBinding }))
      .toEqual({ projectId, homeComputerId: computerId });
  });

  it("keeps the catalog inspection on the lease checked before inventory", async () => {
    const { port, state, commands, afterNextBinding } = await fixture();
    const machine = state[0]!;
    const { projectId, computerId } = await port.resolveProjectCheckout({ computerId: selected, path });
    const before = commands();
    const expectedBinding = { computerId, bindingId: machine.bindingId };
    afterNextBinding(() => { machine.bindingId = "reconnected-ci"; });
    await expect(port.readProject(projectId, expectedBinding)).rejects.toMatchObject({ code: "wrong_target" });
    expect(commands()).toBe(before);
  });

  it("reads linked metadata, leaves working-tree status unknown and refuses protected locators", async () => {
    const { port, state } = await fixture();
    const home = state[0]!.root;
    const folder = join(home, path);
    const git = (...args: string[]) => exec("/usr/bin/git", ["-C", folder, ...args], { timeout: 5_000 });
    await writeFile(join(folder, "tracked.txt"), "fixed content\n");
    await git("add", "tracked.txt");
    await git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Initial checkout");
    const checkout = await port.resolveProjectCheckout({ computerId: selected, path });
    expect((await port.readProject(checkout.projectId)).checkouts).toMatchObject([{ ...checkout, git: {
      branch: "topic-ci", ahead: null, behind: null, status: "unavailable",
    } }]);

    const linked = "work/linked";
    await git("worktree", "add", "-b", "topic-linked", join(home, linked));
    const linkedCheckout = await port.resolveProjectCheckout({ computerId: selected, path: linked });
    expect(linkedCheckout.projectId).toBe(checkout.projectId);
    expect((await port.readProject(checkout.projectId)).checkouts).toContainEqual(expect.objectContaining({
      ...linkedCheckout, git: { branch: "topic-linked", ahead: null, behind: null, status: "unavailable" },
    }));

    const copied = "work/copied-marker";
    await mkdir(join(home, copied));
    await copyFile(join(home, linked, ".git"), join(home, copied, ".git"));
    await expect(port.resolveProjectCheckout({ computerId: selected, path: copied }))
      .rejects.toMatchObject({ code: "wrong_target" });
    expect((await port.readProject(checkout.projectId)).checkouts).toHaveLength(2);

    const excluded = join(home, ".ssh", "excluded");
    await mkdir(excluded, { recursive: true });
    await exec("/usr/bin/git", ["init", "--quiet", excluded], { timeout: 5_000 });
    const protectedDir = "work/protected-dir";
    await mkdir(join(home, protectedDir));
    await writeFile(join(home, protectedDir, ".git"), `gitdir: ${excluded}/.git\n`);
    await expect(port.resolveProjectCheckout({ computerId: selected, path: protectedDir }))
      .rejects.toMatchObject({ code: "forbidden" });
    await writeFile(join(folder, ".git", "worktrees", "linked", "commondir"), `${excluded}/.git\n`);
    await expect(port.resolveProjectCheckout({ computerId: selected, path: linked }))
      .rejects.toMatchObject({ code: "forbidden" });
  });
});
