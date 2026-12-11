import { createUnixSocketTempDir } from "../helpers/unix-socket-temp.js";
import { chmod, lstat, mkdir, readFile, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID } from "../../packages/scope-runtime/src/bot-profile.js";
import { createScopeRuntimeController } from "../../packages/scope-runtime/src/supervisor.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildFixedSystemdRunArgs,
  createSystemdScopeRuntimeLauncher,
  nextExecutionGeneration,
  type ScopeRuntimeCommandRunner,
} from "../../packages/scope-runtime/src/systemd-launcher.js";
import {
  SCOPE_RUNTIME_HARNESS_VERSION,
  SCOPE_RUNTIME_PROFILE_DIGEST,
  SCOPE_RUNTIME_PROFILE_ID,
  SCOPE_RUNTIME_PROFILE_VERSION,
} from "../../packages/scope-runtime/src/profile.js";

const RUNTIME_HANDLE = "runtime_22222222222222222222222222222222";
const SCOPE_HANDLE = "scope_11111111111111111111111111111111";
const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.allSettled(cleanup.splice(0).map((remove) => remove()));
});

async function fixture() {
  const root = await createUnixSocketTempDir();
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const sdkDirectory = join(root, "sdk");
  const nativeDirectory = join(root, "native");
  const workerFile = join(root, "worker.js");
  const brokerSocket = join(root, "broker.sock");
  const stateRoot = join(root, "state");
  const runtimeRoot = join(root, "runtime");
  const runtimeBin = join(runtimeRoot, "bin");
  await mkdir(sdkDirectory);
  await mkdir(nativeDirectory);
  await mkdir(runtimeBin, { recursive: true });
  await writeFile(join(sdkDirectory, "sdk.mjs"), "export {};\n");
  await writeFile(join(nativeDirectory, "claude"), "#!/bin/sh\nexit 0\n");
  await chmod(join(nativeDirectory, "claude"), 0o755);
  const codexBinary = join(runtimeBin, "codex");
  await writeFile(codexBinary, "#!/bin/sh\nexit 0\n");
  await chmod(codexBinary, 0o755);
  await writeFile(workerFile, "setInterval(() => {}, 1000);\n");
  const broker: Server = createServer();
  await new Promise<void>((resolve, reject) => {
    broker.once("error", reject);
    broker.listen(brokerSocket, resolve);
  });
  cleanup.push(() => new Promise<void>((resolve) => broker.close(() => resolve())));
  return {
    root, sdkDirectory, nativeDirectory, workerFile, brokerSocket, stateRoot,
    nodeBinary: process.execPath, codexBinary,
  };
}

const launch = {
  runtimeHandle: RUNTIME_HANDLE,
  scopeHandle: SCOPE_HANDLE,
  workload: "chat_ai" as const,
  adapterId: "claude-code",
  harnessVersion: "2.1.301",
  executionGeneration: "7",
};

async function writeProvenance(
  stateRoot: string,
  suffix: string,
  overrides: Record<string, unknown> = {},
) {
  await writeFile(join(stateRoot, "runtimes", suffix, "provenance.json"), JSON.stringify({
    version: 1,
    runtimeHandle: `runtime_${suffix}`,
    profileId: SCOPE_RUNTIME_PROFILE_ID,
    profileVersion: SCOPE_RUNTIME_PROFILE_VERSION,
    profileDigest: SCOPE_RUNTIME_PROFILE_DIGEST,
    workload: "chat_ai",
    adapterId: "claude-code",
    harnessVersion: SCOPE_RUNTIME_HARNESS_VERSION,
    executionGeneration: "7",
    ...overrides,
  }));
}

describe("hosted bound Stop", () => {
  const known = { runtimeHandle: RUNTIME_HANDLE, executionGeneration: "7" };
  const unit = `matrix-scope-runtime-${RUNTIME_HANDLE.slice(8)}.service`;

  it.each([
    ["native Chat", false, false, false, undefined],
    ["Matrix Bot group", false, false, false, undefined],
    ["native Chat interrupted during submission", true, true, false, undefined],
    ["Matrix Bot group with late manager visibility", true, false, false, undefined],
    ["native Chat worker exited before restart", true, false, true, undefined],
    ["startup unit journal write failure", true, true, false, "restart"],
    ["orphan readiness journal write failure", true, false, true, "restart"],
    ["native launch journal write failure", false, false, false, "launch"],
    ["lost submission reply with successful cleanup", true, false, true, undefined, true],
  ] as const)(
    "%s recovers exact Stop proof across restarts",
    async (surface, interrupted, observedAtStartup, orphanReady, failedWrite, cleanupSucceeds) => {
      const bot = surface.startsWith("Matrix Bot");
      const scopeHandle = bot
        ? `scope_${createHash("sha256").update("bot-group:user_stop_fixture:group_scope:chat_fixture:bot_fixture").digest("hex").slice(0, 32)}`
        : SCOPE_HANDLE;
      const binding = {
        ownerType: "personal" as const, ownerId: "user_stop_fixture",
        scopeHandle, chatId: "chat_fixture", runId: "run_fixture",
      };
      const paths = await fixture();
      const botRuntimeDirectory = join(paths.root, "bot-runtime");
      await mkdir(botRuntimeDirectory);
      await writeFile(join(botRuntimeDirectory, "bot-worker.mjs"), "export {};\n");
      const cgroupRoot = join(paths.root, "cgroup");
      const cgroup = join(cgroupRoot, "system.slice", unit);
      await mkdir(cgroup, { recursive: true });
      await writeFile(join(cgroupRoot, "cgroup.controllers"), "cpu memory pids\n");
      if (cleanupSucceeds) {
        await writeFile(join(cgroup, "cgroup.events"), "populated 0\n");
        await writeFile(join(cgroup, "cgroup.procs"), "");
      }
      const workspace = join(paths.root, "projects", "bound");
      await mkdir(workspace, { recursive: true });
      const runtimeRoot = join(paths.stateRoot, "runtimes", RUNTIME_HANDLE.slice(8));

      const submitted = Promise.withResolvers<void>();
      const finishLaunch = Promise.withResolvers<void>();
      let active = true;
      let managerHasUnit = !interrupted || observedAtStartup || cleanupSucceeds === true;
      let oldProcessFinished = false;
      let lostSubmitReply = false;
      let reportStartupUnit = false;
      const runCommand = vi.fn<ScopeRuntimeCommandRunner>(async (command, args) => {
        if (command === "/usr/bin/systemd-run") {
          submitted.resolve();
          await finishLaunch.promise;
          if (interrupted) {
            if (orphanReady) {
              await writeFile(join(runtimeRoot, "ready"), `${RUNTIME_HANDLE}\n`, { mode: 0o600 });
            }
            lostSubmitReply = true;
            throw new Error("Systemd submission reply was lost");
          }
          await writeFile(join(runtimeRoot, "ready"), `${RUNTIME_HANDLE}\n`, { mode: 0o600 });
        } else if (args[0] === "list-units" && reportStartupUnit && managerHasUnit) {
          return { stdout: `${unit} loaded deactivating stop-sigterm\n` };
        } else if (args[0] === "stop" && lostSubmitReply && !oldProcessFinished) {
          if (cleanupSucceeds) {
            managerHasUnit = false;
            active = false;
          } else {
            // The old supervisor could not confirm submission or its cleanup.
            throw Object.assign(new Error("Systemd cleanup reply was lost"), { code: "EIO" });
          }
        } else if (args[0] === "show") {
          if (lostSubmitReply && !oldProcessFinished && !cleanupSucceeds) {
            throw Object.assign(new Error("Systemd observation was unavailable"), { code: "EIO" });
          }
          const running = managerHasUnit && active;
          return { stdout: [
            `Id=${unit}`, `LoadState=${managerHasUnit ? "loaded" : "not-found"}`,
            `ActiveState=${running ? "deactivating" : "inactive"}`,
            `SubState=${running ? "stop-sigterm" : "dead"}`, `MainPID=${running ? "91" : "0"}`,
            "ControlPID=0", `TasksCurrent=${running ? "1" : "0"}`,
            `ControlGroup=${managerHasUnit ? `/system.slice/${unit}` : ""}`, "Job=",
          ].join("\n") + "\n" };
        }
        return { stdout: args[0] === "is-active" ? "active\n" : "" };
      });
      const controller = (executionGeneration: string) => createScopeRuntimeController({
        launcher: createSystemdScopeRuntimeLauncher({
          ...paths, runCommand, sandboxRoots: [join(paths.root, "projects")],
          botRuntimeDirectory, managedPiSandboxRoots: [join(paths.root, "projects")],
          stopInspection: { cgroupRoot, timeoutMs: 200, pollMs: 2 },
        }),
        executionGeneration, createRuntimeHandle: () => RUNTIME_HANDLE,
      });
      const original = await controller("7");
      const create = {
        version: 1, type: "runtime.create", requestId: randomUUID(), scopeHandle,
        profileId: bot ? SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID : SCOPE_RUNTIME_PROFILE_ID,
        workload: bot ? "bot_agent" : "chat_ai", adapterId: bot ? "matrix-bot" : launch.adapterId,
        harnessVersion: bot ? "1.0.0" : launch.harnessVersion, binding,
        sandbox: {
          version: 1, scopeHandle, actorId: "user_stop_fixture",
          worktree: { hostPath: workspace, mode: "ro", fingerprint: "a".repeat(64) },
          network: bot ? "broker_only" : "none",
        },
      } as const;
      const stop = { version: 1, type: "runtime.stop.bound", requestId: randomUUID(), binding } as const;
      await expect(original.handle({ ...create, binding: { ...binding, scopeHandle: `scope_${"f".repeat(32)}` } }))
        .resolves.toMatchObject({ ok: false, error: "invalid_request" });
      const pending = original.handle(create);
      let scratchPath: string | undefined;
      try {
        expect(await Promise.race([pending, submitted.promise.then(() => "submitted")])).toBe("submitted");
        const receipts = join(paths.stateRoot, "bound-runs");
        const [record, ...otherRecords] = await readdir(receipts);
        expect(record).toBeDefined();
        expect(otherRecords).toEqual([]);
        scratchPath = join(receipts, `${record}.pending`);
        if (failedWrite === "launch" || (failedWrite === "restart" && orphanReady)) await mkdir(scratchPath);
        expect(JSON.parse(await readFile(join(receipts, record!), "utf8")))
          .toMatchObject({ binding, identity: known, state: "launching" });
        await expect(original.handle(stop)).resolves.toMatchObject({ ok: false });
        expect(runCommand.mock.calls.some(([, args]) => args[0] === "stop")).toBe(false);
      } finally {
        finishLaunch.resolve();
      }
      await expect(pending).resolves.toMatchObject(interrupted || failedWrite === "launch"
        ? { ok: false } : { ok: true, state: "running", ...known });
      oldProcessFinished = true;
      if (!interrupted && !failedWrite) {
        await expect(original.handle({ ...create, requestId: randomUUID() })).resolves.toMatchObject({ ok: false });
      }

      // Reconstruct from only durable state and the manager after the old
      // process has lost its response. The gateway has no persisted handle.
      if (failedWrite === "restart" && !orphanReady) await mkdir(scratchPath!);
      reportStartupUnit = observedAtStartup;
      let restarted = failedWrite === "launch" ? original : await controller("8");
      reportStartupUnit = false;
      if (observedAtStartup || failedWrite === "launch") managerHasUnit = false;
      if (failedWrite) {
        await expect(lstat(runtimeRoot)).resolves.toEqual(expect.anything());
        if (failedWrite === "restart") {
          restarted = await controller("9");
          await expect(lstat(runtimeRoot)).resolves.toEqual(expect.anything());
        }
        await writeFile(join(cgroup, "cgroup.events"), "populated 0\n");
        await writeFile(join(cgroup, "cgroup.procs"), "");
        await expect(restarted.handle(stop)).resolves.toMatchObject({ ok: false });
        await expect(lstat(runtimeRoot)).resolves.toEqual(expect.anything());
        await rm(scratchPath!, { recursive: true });
      }
      expect(restarted.size()).toBe(0);
      runCommand.mockClear();
      await expect(restarted.handle({ ...stop, binding: { ...binding, runId: "run_other" }, known }))
        .resolves.toMatchObject({ ok: false });
      await expect(restarted.handle({ ...stop, known: { ...known, executionGeneration: "8" } }))
        .resolves.toMatchObject({ ok: false });
      expect(runCommand).not.toHaveBeenCalled();

      if (cleanupSucceeds) {
        await expect(restarted.handle({ ...stop, known })).resolves.toMatchObject({ ok: true, state: "stopped", ...known });
        expect(runCommand).not.toHaveBeenCalled();
        await expect(lstat(runtimeRoot)).rejects.toMatchObject({ code: "ENOENT" });
        return;
      }
      if (interrupted && !observedAtStartup && !orphanReady) {
        await writeFile(join(cgroup, "cgroup.events"), "populated 0\n");
        await writeFile(join(cgroup, "cgroup.procs"), "");
        await expect(restarted.handle(stop)).resolves.toMatchObject({ ok: false });
        expect(runCommand.mock.calls.some(([, args]) => args[0] === "stop")).toBe(false);
        managerHasUnit = true;
      }
      if (managerHasUnit) await expect(restarted.handle(stop)).resolves.toMatchObject({ ok: false });
      active = false;
      await writeFile(join(cgroup, "cgroup.events"), "populated 1\n");
      await writeFile(join(cgroup, "cgroup.procs"), "91\n");
      await expect(restarted.handle(stop)).resolves.toMatchObject({ ok: false });
      await writeFile(join(cgroup, "cgroup.events"), "populated 0\n");
      await writeFile(join(cgroup, "cgroup.procs"), "");
      await expect(restarted.handle(stop)).resolves.toMatchObject({ ok: true, state: "stopped", ...known });
      await expect(lstat(runtimeRoot)).rejects.toMatchObject({ code: "ENOENT" });

      const replay = await controller("10");
      runCommand.mockClear();
      await expect(replay.handle({ ...stop, requestId: randomUUID(), known }))
        .resolves.toMatchObject({ ok: true, state: "stopped", ...known });
      expect(runCommand).not.toHaveBeenCalled();
      await expect(replay.handle({ ...create, requestId: randomUUID() })).resolves.toMatchObject({ ok: false });
      expect(runCommand).not.toHaveBeenCalledWith("/usr/bin/systemd-run", expect.anything());
    },
  );
});

describe("scope runtime systemd launcher", () => {
  it("advertises the Chat profile before the gateway has opened its broker socket", async () => {
    const paths = await fixture();
    await rm(paths.brokerSocket);
    const runCommand = vi.fn(async () => ({ stdout: "" }));
    const launcher = createSystemdScopeRuntimeLauncher({ ...paths, runCommand });

    await expect(launcher.supportedAdapters?.()).resolves.toContainEqual({
      adapterId: "claude-code", harnessVersion: SCOPE_RUNTIME_HARNESS_VERSION, workloads: ["chat_ai"],
    });
    await expect(launcher.start(launch)).rejects.toMatchObject({ code: "ENOENT" });
    expect(runCommand).not.toHaveBeenCalledWith("/usr/bin/systemd-run", expect.anything());
  });
  it("advertises Codex only when the fixed native binary has the pinned version", async () => {
    const paths = await fixture();
    const verified = createSystemdScopeRuntimeLauncher({
      ...paths,
      runCommand: vi.fn(async (command) => ({
        stdout: command === paths.codexBinary ? "codex-cli 0.171.0\n" : "",
      })),
    });
    await expect(verified.supportedAdapters?.()).resolves.toEqual([
      { adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai"] },
      { adapterId: "codex", harnessVersion: "0.171.0", workloads: ["chat_ai"] },
    ]);

    const changed = createSystemdScopeRuntimeLauncher({
      ...paths,
      runCommand: vi.fn(async (command) => ({
        stdout: command === paths.codexBinary ? "codex-cli 0.162.2\n" : "",
      })),
    });
    await expect(changed.supportedAdapters?.()).resolves.toEqual([
      { adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai"] },
    ]);
  });

  it("starts before the gateway-owned broker socket exists", async () => {
    const paths = await fixture();
    await unlink(paths.brokerSocket);
    const launcher = createSystemdScopeRuntimeLauncher({
      ...paths,
      runCommand: vi.fn(async () => ({ stdout: "" })),
    });

    await expect(launcher.supportedAdapters?.()).resolves.toEqual([
      { adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai"] },
    ]);
  });

  it("builds only the source-controlled profile and fixed worker command", () => {
    const args = buildFixedSystemdRunArgs(launch, {
      scopeRoot: "/var/lib/matrix-scope-runtime/runtimes/222/root",
      sdkDirectory: "/opt/matrix/app/node_modules/sdk",
      nativeDirectory: "/opt/matrix/app/node_modules/native",
      workerFile: "/opt/matrix/app/packages/scope-runtime/dist/worker.js",
      brokerSocket: "/run/matrix-scope-runtime/broker.sock",
      readinessFile: "/var/lib/matrix-scope-runtime/runtimes/222/ready",
      commandDirectory: "/var/lib/matrix-scope-runtime/runtimes/222/command",
      nodeBinary: "/opt/matrix/runtime/node/bin/node",
    });

    expect(args).toContain("--property=DynamicUser=yes");
    expect(args).toContain("--property=PrivateUsers=yes");
    expect(args).toContain("--property=PrivateNetwork=yes");
    expect(args).toContain("--property=MemoryMax=1073741824");
    expect(args).toContain("--property=TasksMax=256");
    expect(args).toContain("--property=BindReadOnlyPaths=/usr/bin/env");
    expect(args).toContain("--property=BindPaths=/var/lib/matrix-scope-runtime/runtimes/222/ready:/run/matrix-scope-readiness/ready");
    expect(args).toContain("--property=BindPaths=/var/lib/matrix-scope-runtime/runtimes/222/command:/run/matrix-scope-command");
    expect(args).not.toContain("--collect");
    expect(args.slice(args.indexOf("--") + 1)).toEqual([
      "/usr/bin/env",
      "-i",
      "HOME=/workspace",
      "PATH=/opt/matrix/runtime/node/bin",
      "MATRIX_SCOPE_RUNTIME=1",
      "/opt/matrix/runtime/node/bin/node",
      "/opt/matrix/scope-runtime/worker.mjs",
      RUNTIME_HANDLE,
      SCOPE_HANDLE,
      "chat_ai",
      "claude-code",
      "2.1.301",
      "7",
    ]);
    expect(JSON.stringify(args)).not.toMatch(/OWNER_TOKEN|\/home\/matrix|\/run\/systemd\/private/);
  });

  it("prepares a private root, starts the fixed unit, reconciles handles, and cleans up on stop", async () => {
    const paths = await fixture();
    await mkdir(join(
      paths.stateRoot,
      "runtimes/33333333333333333333333333333333",
    ), { recursive: true });
    await writeFile(join(
      paths.stateRoot,
      "runtimes/33333333333333333333333333333333/ready",
    ), "runtime_33333333333333333333333333333333\n");
    await writeProvenance(paths.stateRoot, "33333333333333333333333333333333");
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const runCommand: ScopeRuntimeCommandRunner = vi.fn(async (command, args) => {
      calls.push({ command, args });
      if (args[0] === "list-units") {
        return { stdout: "matrix-scope-runtime-33333333333333333333333333333333.service loaded active running\n" };
      }
      if (args[0] === "show") return { stdout: [
        "Id=matrix-scope-runtime-22222222222222222222222222222222.service",
        "LoadState=loaded", "ActiveState=inactive", "SubState=dead", "MainPID=0",
        "ControlPID=0", "TasksCurrent=0", "ControlGroup=", "Job=",
      ].join("\n") + "\n" };
      if (command === "/usr/bin/systemd-run") {
        await writeFile(join(
          paths.stateRoot,
          "runtimes/22222222222222222222222222222222/ready",
        ), `${RUNTIME_HANDLE}\n`, { mode: 0o600 });
      }
      return { stdout: "active\n" };
    });
    const cgroupRoot = join(paths.stateRoot, "cgroup");
    await mkdir(cgroupRoot, { recursive: true });
    await writeFile(join(cgroupRoot, "cgroup.controllers"), "cpu memory pids\n");
    const launcher = createSystemdScopeRuntimeLauncher({ ...paths, runCommand, stopInspection: { cgroupRoot } });

    await expect(launcher.list()).resolves.toEqual([{
      runtimeHandle: "runtime_33333333333333333333333333333333",
      executionGeneration: "7",
    }]);
    const previousUmask = process.umask(0o007);
    try {
      await expect(launcher.start(launch)).resolves.toBeUndefined();
    } finally {
      process.umask(previousUmask);
    }
    const runtimeRoot = join(paths.stateRoot, "runtimes", "22222222222222222222222222222222");
    const sandboxRoot = join(runtimeRoot, "root");
    expect((await stat(runtimeRoot)).mode & 0o777).toBe(0o700);
    expect((await stat(join(runtimeRoot, "command"))).mode & 0o777).toBe(0o733);
    for (const path of [
      sandboxRoot,
      join(sandboxRoot, "opt"),
      join(sandboxRoot, "opt/matrix/scope-runtime"),
      join(sandboxRoot, "run/matrix-scope"),
    ]) expect((await stat(path)).mode & 0o777).toBe(0o755);
    expect((await stat(join(sandboxRoot, "run/matrix-scope-readiness"))).mode & 0o777).toBe(0o755);
    expect((await stat(join(sandboxRoot, "run/matrix-scope-readiness/ready"))).mode & 0o777).toBe(0o644);
    expect((await stat(join(runtimeRoot, "ready"))).mode & 0o777).toBe(0o622);
    expect(JSON.parse(await readFile(join(runtimeRoot, "provenance.json"), "utf8")))
      .toMatchObject({
        runtimeHandle: RUNTIME_HANDLE,
        profileDigest: SCOPE_RUNTIME_PROFILE_DIGEST,
        harnessVersion: SCOPE_RUNTIME_HARNESS_VERSION,
        executionGeneration: "7",
      });
    expect((await lstat(
      join(sandboxRoot, "opt/matrix/scope-runtime/worker.mjs"),
    )).isFile()).toBe(true);
    expect((await lstat(join(sandboxRoot, "usr/bin/env"))).isFile()).toBe(true);
    expect(calls.some((call) => call.command === "/usr/bin/systemd-run")).toBe(true);
    let workerFrame: Record<string, unknown> | undefined;
    const worker = createServer({ allowHalfOpen: true }, (socket) => {
      let input = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => { input += chunk; });
      socket.once("end", () => {
        workerFrame = JSON.parse(input) as Record<string, unknown>;
        socket.end(`${JSON.stringify({
          version: 1,
          type: "runtime.chat.result",
          requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1",
          ok: true,
          runtimeHandle: RUNTIME_HANDLE,
          executionGeneration: "7",
          text: "Scoped answer",
        })}\n`);
      });
    });
    await new Promise<void>((resolve, reject) => {
      worker.once("error", reject);
      worker.listen(join(runtimeRoot, "command", "worker.sock"), resolve);
    });
    cleanup.push(() => new Promise<void>((resolve) => worker.close(() => resolve())));
    await expect(launcher.runChat({
      runtimeHandle: RUNTIME_HANDLE,
      executionGeneration: "7",
      model: "claude-opus-4-6",
      prompt: "Shared prompt",
    })).resolves.toEqual({ text: "Scoped answer" });
    expect(workerFrame).toMatchObject({
      type: "runtime.chat",
      runtimeHandle: RUNTIME_HANDLE,
      executionGeneration: "7",
      model: "claude-opus-4-6",
      prompt: "Shared prompt",
    });
    await new Promise<void>((resolve) => worker.close(() => resolve()));
    cleanup.pop();
    await expect(launcher.stop(RUNTIME_HANDLE)).resolves.toBeUndefined();
    expect(calls.some((call) => call.args.includes("matrix-scope-runtime-22222222222222222222222222222222.service")))
      .toBe(true);
  });

  it("allows bounded native activation latency and stops a submitted unit before failed-root cleanup", async () => {
    const delayed = await fixture();
    let delayedPolls = 0;
    const delayedRunner: ScopeRuntimeCommandRunner = vi.fn(async (_command, args) => {
      if (args[0]?.startsWith("--unit=")) {
        await writeFile(join(
          delayed.stateRoot,
          "runtimes/22222222222222222222222222222222/ready",
        ), `${RUNTIME_HANDLE}\n`, { mode: 0o600 });
      }
      if (args[0] === "is-active" && delayedPolls++ < 24) {
        throw Object.assign(new Error("activating"), { code: 3 });
      }
      return { stdout: "active\n" };
    });
    const delayedLauncher = createSystemdScopeRuntimeLauncher({ ...delayed, runCommand: delayedRunner });

    await expect(delayedLauncher.start(launch)).resolves.toBeUndefined();
    expect(delayedPolls).toBe(25);

    const failed = await fixture();
    const failedCalls: Array<{ command: string; args: readonly string[] }> = [];
    const failedRunner: ScopeRuntimeCommandRunner = vi.fn(async (command, args) => {
      failedCalls.push({ command, args });
      if (args[0] === "show") return { stdout: "Result=exit-code\nExecMainStatus=203\n" };
      if (args[0] === "is-active") {
        const error = new Error("inactive") as NodeJS.ErrnoException;
        error.code = 3;
        throw error;
      }
      return { stdout: "" };
    });
    const failedLauncher = createSystemdScopeRuntimeLauncher({ ...failed, runCommand: failedRunner });

    await expect(failedLauncher.start(launch)).rejects
      .toThrow(expect.objectContaining({ name: "ScopeRuntimeActivationStatus203Error" }));
    const stopIndex = failedCalls.findIndex((call) => call.args[0] === "stop");
    const resetIndex = failedCalls.findIndex((call) => call.args[0] === "reset-failed");
    expect(stopIndex).toBeGreaterThan(-1);
    expect(resetIndex).toBeGreaterThan(stopIndex);
  }, 20_000);

  it("does not report an active unit as running before the worker readiness marker exists", async () => {
    const paths = await fixture();
    let activePolls = 0;
    const runCommand: ScopeRuntimeCommandRunner = vi.fn(async (_command, args) => {
      if (args[0] === "is-active") {
        activePolls += 1;
        if (activePolls < 3) return { stdout: "active\n" };
        throw Object.assign(new Error("failed"), { code: 3 });
      }
      if (args[0] === "show") return { stdout: "Result=exit-code\nExecMainStatus=1\n" };
      return { stdout: "" };
    });
    const launcher = createSystemdScopeRuntimeLauncher({ ...paths, runCommand });

    await expect(launcher.start(launch)).rejects
      .toThrow(expect.objectContaining({ name: "ScopeRuntimeActivationStatus1Error" }));
    expect(activePolls).toBe(3);
  });

  it("preserves a bounded worker failure class through its fixed exit status", async () => {
    const paths = await fixture();
    const runCommand: ScopeRuntimeCommandRunner = vi.fn(async (_command, args) => {
      if (args[0] === "is-active") {
        throw Object.assign(new Error("failed"), { code: 3 });
      }
      if (args[0] === "show") return { stdout: "Result=exit-code\nExecMainStatus=80\n" };
      return { stdout: "" };
    });
    const launcher = createSystemdScopeRuntimeLauncher({ ...paths, runCommand });

    await expect(launcher.start(launch)).rejects
      .toThrow(expect.objectContaining({ name: "ScopeRuntimeBrokerError" }));
  });

  it("cleans non-active units and orphaned private roots during restart reconciliation", async () => {
    const paths = await fixture();
    const active = "33333333333333333333333333333333";
    const failed = "44444444444444444444444444444444";
    const activating = "55555555555555555555555555555555";
    const orphan = "66666666666666666666666666666666";
    const activeWithoutReadiness = "77777777777777777777777777777777";
    const activeWithStaleProvenance = "88888888888888888888888888888888";
    for (const suffix of [
      active, failed, activating, orphan, activeWithoutReadiness, activeWithStaleProvenance,
    ]) {
      await mkdir(join(paths.stateRoot, "runtimes", suffix), { recursive: true });
    }
    await writeFile(
      join(paths.stateRoot, "runtimes", active, "ready"),
      `runtime_${active}\n`,
    );
    await writeProvenance(paths.stateRoot, active);
    await writeFile(
      join(paths.stateRoot, "runtimes", activeWithStaleProvenance, "ready"),
      `runtime_${activeWithStaleProvenance}\n`,
    );
    await writeProvenance(paths.stateRoot, activeWithStaleProvenance, {
      profileDigest: "0".repeat(64),
    });
    const calls: Array<readonly string[]> = [];
    const runCommand: ScopeRuntimeCommandRunner = vi.fn(async (_command, args) => {
      calls.push(args);
      if (args[0] === "list-units") return { stdout: [
        `matrix-scope-runtime-${active}.service loaded active running`,
        `matrix-scope-runtime-${failed}.service loaded failed failed`,
        `matrix-scope-runtime-${activating}.service loaded activating start`,
        `matrix-scope-runtime-${activeWithoutReadiness}.service loaded active running`,
        `matrix-scope-runtime-${activeWithStaleProvenance}.service loaded active running`,
      ].join("\n") };
      return { stdout: "" };
    });
    const launcher = createSystemdScopeRuntimeLauncher({ ...paths, runCommand });

    await expect(launcher.list()).resolves.toEqual([{
      runtimeHandle: `runtime_${active}`,
      executionGeneration: "7",
    }]);
    expect(calls.some((args) => args[0] === "list-units" && args.includes("--all"))).toBe(true);
    for (const suffix of [failed, activating, activeWithoutReadiness, activeWithStaleProvenance]) {
      const unit = `matrix-scope-runtime-${suffix}.service`;
      expect(calls.some((args) => args[0] === "stop" && args[1] === unit)).toBe(true);
      expect(calls.some((args) => args[0] === "reset-failed" && args[1] === unit)).toBe(true);
    }
    await expect(stat(join(paths.stateRoot, "runtimes", failed))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(paths.stateRoot, "runtimes", activating))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(paths.stateRoot, "runtimes", orphan))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(paths.stateRoot, "runtimes", activeWithoutReadiness)))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(paths.stateRoot, "runtimes", activeWithStaleProvenance)))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(paths.stateRoot, "runtimes", active))).resolves.toBeDefined();
  });

  it("increments a durable generation and refuses corrupt state", async () => {
    const root = await createUnixSocketTempDir();
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const path = join(root, "generation");

    await expect(nextExecutionGeneration(path)).resolves.toBe("1");
    await expect(nextExecutionGeneration(path)).resolves.toBe("2");
    await writeFile(path, "not-a-generation\n");
    await expect(nextExecutionGeneration(path)).rejects.toThrow("generation");
  });
});
