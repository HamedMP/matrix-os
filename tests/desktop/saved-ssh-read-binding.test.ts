import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalTerminalHost } from "@desktop/main/local-terminals/host";
import { createSavedSshFolderLister } from "@desktop/main/local-terminals/saved-ssh-folder-list";
import { LOCAL_TERMINAL_VERSION } from "@desktop/shared/local-terminals";
import { fakeCore } from "./fixtures/fake-herdr-core";

type Core = ReturnType<typeof fakeCore>;
type Call = Core["sent"]["calls"][number];
const profileA = "c25c1b02-8e4a-474b-8652-9908a340c220";
const profileB = "8622db12-f0cb-43ba-9e92-2f951792225d";
const fixtures: string[] = [];
afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function start(script: (core: Core, call: Call) => void, profileId = async () => profileA) {
  const root = mkdtempSync(join(tmpdir(), "mx-saved-ssh-"));
  fixtures.push(root);
  const cores: Core[] = [];
  const startCore = vi.fn(async () => { throw new Error("fixture core already running"); });
  const host = createLocalTerminalHost({
    binaryPath: process.execPath, expectedVersion: LOCAL_TERMINAL_VERSION,
    runtimeDir: join(root, "r"), dataDir: join(root, "d"), home: root, shell: "/bin/sh",
    env: { HOME: root, PATH: "/usr/bin" }, uid: userInfo().uid, startCore, profileId,
    openSocket() {
      const core = fakeCore();
      core.onCall(call => script(core, call));
      cores.push(core);
      return core.socket;
    },
  }, { output: vi.fn(), closed: vi.fn() });
  return { host, cores, startCore };
}

describe("saved SSH folder read binding", () => {
  const ci = { name: "ci", id: "fedcba1234567890", target: "tailscale ssh ci", via: true, session: "mx", state: "connected" };
  const directoryCommand = ["python3", "-c", "fixture script", "projects/a folder"] as const;
  const reply = { code: 0, stdout: Buffer.from("fixture listing").toString("base64"), stderr: "", timed_out: false, truncated: false, ms: 1 };

  function savedMachine() {
    let machines: Array<typeof ci & { temporary?: boolean }> = [ci];
    let local = { id: "0123456789abcdef", name: "desktop" };
    let profile = profileA;
    let beforeReply: (() => void) | undefined;
    let beforeListReply: (() => void) | undefined;
    const executions: Call["params"][] = [];
    const h = start((core, call) => {
      if (call.method === "server.status") core.reply(call.id, { result: { core: local } });
      if (call.method === "machine.list") {
        beforeListReply?.();
        core.reply(call.id, { result: { machines } });
      }
      if (call.method === "machine.exec") {
        executions.push(call.params);
        beforeReply?.();
        core.reply(call.id, { result: reply });
      }
    }, async () => profile);
    return { ...h, executions, changeMachines: (next: typeof machines) => { machines = next; },
      changeLocal: (next: typeof local) => { local = next; }, changeProfile: (next: string) => { profile = next; },
      onExec: (callback: () => void) => { beforeReply = callback; },
      onList: (callback: () => void) => { beforeListReply = callback; } };
  }

  it("routes signed-out ci through the existing private core by verified core ID and keeps a stable binding for paging", async () => {
    const { host, executions, cores, startCore } = savedMachine();
    try {
      const request = () => host.withSavedSshRead("ssh:ci", async ({ bindingId, run }) => ({ bindingId, result: await run(directoryCommand) }));
      const first = await request();
      expect(first.bindingId).toBeTruthy();
      expect(first.bindingId).not.toContain(ci.target);
      expect(first.result).toEqual(reply);
      expect(await request()).toEqual(first);
      expect(executions).toEqual([
        { on: ci.id, argv: directoryCommand, timeout: expect.any(Number) },
        { on: ci.id, argv: directoryCommand, timeout: expect.any(Number) },
      ]);
      expect(cores).toHaveLength(1);
      expect(startCore).not.toHaveBeenCalled();
    } finally { host.dispose(); }
  });

  it.each(["session", "route"] as const)("invalidates a selected inventory proof after an identical-display raw %s change", async (changed) => {
    const { host, cores, changeMachines, executions } = savedMachine();
    const route = `ssh ci ${"x".repeat(255)}`;
    changeMachines([{ ...ci, target: `${route} original` }]);
    try {
      const displayed = await host.machines();
      const startCallCount = cores[0]!.sent.calls.length;
      const [selected] = await host.savedSshFolderBindings();
      expect(selected).toEqual({ computerId: "ssh:ci", bindingId: expect.stringMatching(/^[\w-]{43}$/) });
      expect(cores[0]!.sent.calls.slice(startCallCount).map(call => call.method)).toEqual(["server.status", "machine.list"]);
      const liveBinding = () => host.withSavedSshRead("ssh:ci", async ({ bindingId }) => bindingId);
      expect(await liveBinding()).toBe(selected!.bindingId);

      changeMachines([{ ...ci, target: `${route} ${changed === "route" ? "replacement" : "original"}`,
        session: changed === "session" ? "other" : ci.session }]);
      expect(await host.machines()).toEqual(displayed);
      const listFolders = createSavedSshFolderLister(host.withSavedSshRead);
      await expect(listFolders({ computerId: "ssh:ci", path: "" }, undefined, selected!.bindingId))
        .resolves.toEqual({ status: "error", code: "target_changed" });
      expect(executions).toEqual([]);
      const [current] = await host.savedSshFolderBindings();
      expect(current?.bindingId).not.toBe(selected!.bindingId);
      expect(await liveBinding()).toBe(current?.bindingId);
    } finally { host.dispose(); }
  });

  it("issues only connected saved proofs without commands, including when another row shadows a core ID", async () => {
    const { host, changeMachines, executions } = savedMachine();
    try {
      changeMachines([
        ci,
        { ...ci, name: "offline", id: "1111111111111111", state: "unreachable" },
        { ...ci, name: "connecting", id: "2222222222222222", state: "connecting" },
        { ...ci, name: "auth", id: "3333333333333333", state: "needs_login" },
        { ...ci, name: "temporary", id: "4444444444444444", temporary: true },
        { ...ci, name: "unknown", id: "invalid-core" },
        { ...ci, name: "shadowed", id: "5555555555555555" },
        { ...ci, name: "5555555555555555", id: "6666666666666666", state: "unreachable" },
        { ...ci, name: "local-core", id: "0123456789abcdef" },
      ]);
      const bindingId = await host.withSavedSshRead("ssh:ci", async (session) => session.bindingId);
      await expect(host.savedSshFolderBindings()).resolves.toEqual([{ computerId: "ssh:ci", bindingId }]);
      expect(executions).toEqual([]);
    } finally { host.dispose(); }
  });

  it("shares the current profile and connection namespace with the read after either one changes", async () => {
    const { host, cores, changeProfile } = savedMachine();
    try {
      const [first] = await host.savedSshFolderBindings();
      cores[0]!.socket.emit("close");
      const [reconnected] = await host.savedSshFolderBindings();
      expect(reconnected?.bindingId).not.toBe(first?.bindingId);
      changeProfile(profileB);
      const [changed] = await host.savedSshFolderBindings();
      expect(changed?.bindingId).not.toBe(reconnected?.bindingId);
      const bindingId = await host.withSavedSshRead("ssh:ci", async (session) => session.bindingId);
      expect(changed).toEqual({ computerId: "ssh:ci", bindingId });
      expect(cores).toHaveLength(2);
    } finally { host.dispose(); }
  });

  it("refuses to publish inventory proofs when the installation changes during the raw snapshot", async () => {
    const { host, cores, changeProfile, onList, executions } = savedMachine();
    onList(() => changeProfile(profileB));
    try {
      await expect(host.savedSshFolderBindings()).rejects.toMatchObject({ code: "target_changed" });
      expect(cores[0]!.sent.calls.map(call => call.method)).toEqual(["server.status", "machine.list"]);
      const bindingId = await host.withSavedSshRead("ssh:ci", async (session) => session.bindingId);
      await expect(host.savedSshFolderBindings()).resolves.toEqual([{ computerId: "ssh:ci", bindingId }]);
      expect(executions).toEqual([]);
    } finally { host.dispose(); }
  });

  it("rejects temporary, login-required, offline and shadowed machine identities before any command", async () => {
    const { host, changeMachines, changeLocal, executions } = savedMachine();
    try {
      const request = () => host.withSavedSshRead("ssh:ci", ({ run }) => run(directoryCommand));
      for (const [machines, code] of [
        [[{ ...ci, temporary: true }], "unavailable"],
        [[{ ...ci, state: "needs_login" }], "ssh_auth_required"],
        [[{ ...ci, state: "unreachable" }], "offline"],
        [[ci, { ...ci, name: ci.id, id: "8888888888888888" }], "target_changed"],
      ] as const) {
        changeMachines([...machines]);
        await expect(request()).rejects.toMatchObject({ code });
      }
      changeMachines([ci]);
      changeLocal({ id: "0123456789abcdef", name: ci.id });
      await expect(request()).rejects.toMatchObject({ code: "target_changed" });
      expect(executions).toEqual([]);
    } finally { host.dispose(); }
  });

  it("rejects a replaced alias at dispatch and a changed route before publishing the reply", async () => {
    const { host, changeMachines, onExec, executions } = savedMachine();
    try {
      await expect(host.withSavedSshRead("ssh:ci", ({ run }) => {
        changeMachines([{ ...ci, id: "8888888888888888" }]);
        return run(directoryCommand);
      })).rejects.toMatchObject({ code: "target_changed" });
      expect(executions).toEqual([]);
      changeMachines([ci]);
      onExec(() => changeMachines([{ ...ci, session: "different" }]));
      await expect(host.withSavedSshRead("ssh:ci", ({ run }) => run(directoryCommand))).rejects.toMatchObject({ code: "target_changed" });
      expect(executions).toHaveLength(1);
    } finally { host.dispose(); }
  });

  it("does not retarget a selected alias behind deferred removal and re-add", async () => {
    const removalStarted = Promise.withResolvers<void>();
    const releaseRemoval = Promise.withResolvers<void>();
    const replacement = { ...ci, id: "8888888888888888", target: "replacement.example.test", via: false };
    let machines = [ci];
    const executions: Call["params"][] = [];
    const { host } = start((core, call) => {
      if (call.method === "server.status") core.reply(call.id, { result: { core: { id: "0123456789abcdef", name: "desktop" } } });
      if (call.method === "machine.list") core.reply(call.id, { result: { machines } });
      if (call.method === "machine.rm") {
        removalStarted.resolve();
        void releaseRemoval.promise.then(() => {
          machines = [];
          core.reply(call.id, { result: {} });
        });
      }
      if (call.method === "machine.add") {
        machines = [replacement];
        core.reply(call.id, { result: replacement });
      }
      if (call.method === "machine.exec") {
        executions.push(call.params);
        core.reply(call.id, { result: reply });
      }
    });
    try {
      const removing = host.removeMachine("ci");
      await removalStarted.promise;
      const adding = host.addMachine({ name: "ci", target: replacement.target });
      const list = vi.fn(({ run }: { run(argv: readonly string[]): Promise<unknown> }) => run(directoryCommand));
      const result = host.withSavedSshRead("ssh:ci", list).then((value) => ({ value }), (error: unknown) => ({ error }));
      // The captured machine is still present while the queued replacement waits for acknowledgment.
      await new Promise(resolve => setImmediate(resolve));
      releaseRemoval.resolve();
      await removing;
      expect(await adding).toMatchObject({ ok: true, machine: { coreId: replacement.id } });
      expect(await result).toMatchObject({ error: { code: "target_changed" } });
      expect(list).not.toHaveBeenCalled();
      expect(executions).toEqual([]);
    } finally {
      releaseRemoval.resolve();
      host.dispose();
    }
  });

  it("keeps checkout authority through reconnect while retiring the old reply and paging binding", async () => {
    const { host, cores, onExec, executions } = savedMachine();
    const restarted = savedMachine();
    try {
      const readIds = async ({ authorityId, bindingId }: { authorityId: string; bindingId: string }) => ({ authorityId, bindingId });
      const binding = () => host.withSavedSshRead("ssh:ci", readIds);
      const old = await binding();
      expect(old.authorityId).toMatch(/^[a-zA-Z0-9_-]{43}$/);
      onExec(() => cores[0]!.socket.emit("close"));
      await expect(host.withSavedSshRead("ssh:ci", ({ run }) => run(directoryCommand))).rejects.toMatchObject({ code: "target_changed" });
      expect(cores).toHaveLength(1);
      expect(executions).toHaveLength(1);
      const reconnected = await binding();
      expect(reconnected.authorityId).toBe(old.authorityId);
      expect(reconnected.bindingId).not.toBe(old.bindingId);
      expect(cores).toHaveLength(2);
      const freshHost = await restarted.host.withSavedSshRead("ssh:ci", readIds);
      expect(freshHost.authorityId).toBe(old.authorityId);
      expect(freshHost.bindingId).not.toBe(reconnected.bindingId);
    } finally {
      host.dispose();
      restarted.host.dispose();
    }
  });

  it("gives a different checkout authority to a replaced core, route, or installation profile", async () => {
    const { host, changeMachines, changeProfile } = savedMachine();
    try {
      const authority = () => host.withSavedSshRead("ssh:ci", async ({ authorityId }) => authorityId);
      const original = await authority();
      changeMachines([{ ...ci, id: "8888888888888888" }]);
      expect(await authority()).not.toBe(original);
      changeMachines([{ ...ci, target: "tailscale ssh another-ci" }]);
      expect(await authority()).not.toBe(original);
      changeMachines([{ ...ci, session: "other" }]);
      expect(await authority()).not.toBe(original);
      changeMachines([ci]);
      changeProfile(profileB);
      expect(await authority()).not.toBe(original);
    } finally { host.dispose(); }
  });

  it("drops a directory observation when its installation profile changes during the read", async () => {
    const { host, changeProfile, executions, onExec } = savedMachine();
    onExec(() => changeProfile(profileB));
    try {
      await expect(host.withSavedSshRead("ssh:ci", ({ run }) => run(directoryCommand))).rejects.toMatchObject({ code: "target_changed" });
      expect(executions).toHaveLength(1);
    } finally { host.dispose(); }
  });

  it("discards a reply after cancellation and spends no second command on the retired request", async () => {
    const { host, onExec, executions } = savedMachine();
    const controller = new AbortController();
    onExec(() => controller.abort());
    try {
      const request = () => host.withSavedSshRead("ssh:ci", ({ run }) => run(directoryCommand), controller.signal);
      await expect(request()).rejects.toMatchObject({ name: "AbortError" });
      await expect(request()).rejects.toMatchObject({ name: "AbortError" });
      expect(executions).toHaveLength(1);
    } finally { host.dispose(); }
  });
});
