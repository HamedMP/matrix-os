import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ScopeRuntimeRequestSchema,
  type ScopeRuntimeResponse,
} from "../../packages/scope-runtime/src/protocol.js";
import { SCOPE_RUNTIME_SANDBOX_POLICY_DIGEST, SCOPE_RUNTIME_SANDBOX_POLICY_VERSION } from "../../packages/scope-runtime/src/sandbox.js";
import {
  ScopeRuntimeClientError,
  createScopeRuntimeClient,
  type ScopeRuntimeProfileCatalog,
} from "../../packages/gateway/src/collaboration/scope-runtime-client.js";

const PROFILE_DIGEST = "6650e74684fd322251882f65c36e1226149087dac346eee8a43da426a57fad8e";
const REQUEST_ID = "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1";
const SCOPE_HANDLE = "scope_11111111111111111111111111111111";
const RUNTIME_HANDLE = "runtime_22222222222222222222222222222222";
const catalog: ScopeRuntimeProfileCatalog = {
  "scope-runtime-chat-v1": {
    profileVersion: 1,
    profileDigest: PROFILE_DIGEST,
    identity: { mode: "dynamic", uidMin: 61_184, uidMax: 65_519 },
    sandbox: { policyVersion: SCOPE_RUNTIME_SANDBOX_POLICY_VERSION, policyDigest: SCOPE_RUNTIME_SANDBOX_POLICY_DIGEST },
    supportedAdapters: {
      "claude-code": { harnessVersions: ["2.1.301"], workloads: ["chat_ai"] },
    },
  },
};

const sharedSandbox = {
  version: 1 as const, scopeHandle: SCOPE_HANDLE, actorId: "user_member",
  worktree: { hostPath: "/srv/shared/project", mode: "rw" as const, fingerprint: "a".repeat(64) },
  network: "none" as const,
};

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.allSettled(cleanup.splice(0).map((remove) => remove()));
});

async function socketPath(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  return join(root, "scope-runtime.sock");
}

async function listen(
  path: string,
  respond: (frame: unknown, socket: Socket) => ScopeRuntimeResponse | undefined,
): Promise<{ frames: unknown[]; close(): Promise<void> }> {
  await mkdir(dirname(path), { recursive: true });
  const frames: unknown[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.setEncoding("utf8");
    let input = "";
    socket.on("data", (chunk) => {
      input += chunk;
    });
    socket.on("end", () => {
      const frame = JSON.parse(input) as unknown;
      frames.push(frame);
      const response = respond(frame, socket);
      if (response) socket.end(`${JSON.stringify(response)}\n`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanup.push(close);
  return { frames, close };
}

function capabilityResponse(requestId = REQUEST_ID): ScopeRuntimeResponse {
  return {
    version: 1,
    type: "capability.result",
    requestId,
    ok: true,
    supervisorVersion: "1.0.0",
    profile: {
      profileId: "scope-runtime-chat-v1",
      profileVersion: 1,
      profileDigest: PROFILE_DIGEST,
      executionGeneration: "1",
      identity: { mode: "dynamic", uidMin: 61_184, uidMax: 65_519 },
      limits: {
        memoryMaxBytes: 1_073_741_824,
        cpuQuotaPercent: 200,
        tasksMax: 256,
        storageMaxBytes: 10_737_418_240,
      },
      adapters: [{ adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai"] }],
      sandbox: { policyVersion: SCOPE_RUNTIME_SANDBOX_POLICY_VERSION, policyDigest: SCOPE_RUNTIME_SANDBOX_POLICY_DIGEST, workloads: ["chat_ai"] },
    },
  };
}

describe("scope runtime protocol", () => {
  it("accepts only opaque fixed-profile requests and rejects injection fields", () => {
    expect(ScopeRuntimeRequestSchema.parse({
      version: 1,
      type: "runtime.create",
      requestId: REQUEST_ID,
      scopeHandle: SCOPE_HANDLE,
      profileId: "scope-runtime-chat-v1",
      workload: "chat_ai",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
    })).toEqual(expect.objectContaining({ scopeHandle: SCOPE_HANDLE }));

    for (const injected of [
      { command: "/bin/sh" },
      { environment: { OWNER_TOKEN: "secret" } },
      { hostPath: "/home/matrix/home" },
      { unitProperties: { BindPaths: "/" } },
      { uid: 0 },
    ]) {
      expect(ScopeRuntimeRequestSchema.safeParse({
        version: 1,
        type: "runtime.create",
        requestId: REQUEST_ID,
        scopeHandle: SCOPE_HANDLE,
        profileId: "scope-runtime-chat-v1",
        workload: "chat_ai",
        adapterId: "claude-code",
        harnessVersion: "2.1.301",
        ...injected,
      }).success).toBe(false);
    }

    expect(ScopeRuntimeRequestSchema.parse({
      version: 1,
      type: "runtime.chat",
      requestId: REQUEST_ID,
      runtimeHandle: RUNTIME_HANDLE,
      executionGeneration: "1",
      model: "claude-opus-4-6",
      prompt: "Summarize the visible shared discussion.",
    })).toMatchObject({ type: "runtime.chat", runtimeHandle: RUNTIME_HANDLE });
    expect(ScopeRuntimeRequestSchema.safeParse({
      version: 1,
      type: "runtime.chat",
      requestId: REQUEST_ID,
      runtimeHandle: RUNTIME_HANDLE,
      executionGeneration: "1",
      model: "claude-opus-4-6",
      prompt: "Run with owner context",
      ownerHome: "/home/matrix/home",
    }).success).toBe(false);
  });
});

describe("scope runtime client", () => {
  it("advertises capability only for the exact measured profile and harness", async () => {
    const path = await socketPath("matrix-scope-client-");
    const server = await listen(path, (frame) => {
      const request = ScopeRuntimeRequestSchema.parse(frame);
      expect(request.type).toBe("capability.get");
      return capabilityResponse(request.requestId);
    });
    const client = createScopeRuntimeClient({
      socketPath: path,
      profileCatalog: catalog,
      timeoutMs: 1_000,
      createRequestId: () => REQUEST_ID,
    });

    await expect(client.refreshCapability()).resolves.toMatchObject({
      available: true,
      profileId: "scope-runtime-chat-v1",
      executionGeneration: "1",
      supportedAdapters: [{
        adapterId: "claude-code",
        harnessVersion: "2.1.301",
        workloads: ["chat_ai"],
      }],
    });
    expect(client.capability()).toEqual(expect.objectContaining({ available: true }));
    expect(server.frames).toHaveLength(1);
    await client.close();
  });

  it.each([
    ["unknown profile", { profile: { profileId: "scope-runtime-proof-v2" } }],
    ["changed profile digest", { profile: { profileDigest: "b".repeat(64) } }],
    ["unmeasured harness", { profile: { adapters: [{ adapterId: "claude-code", harnessVersion: "2.1.33", workloads: ["chat_ai"] }] } }],
    ["root workload", { profile: { identity: { mode: "static", uid: 0 } } }],
  ])("fails closed for %s", async (_label, replacement) => {
    const path = await socketPath("matrix-scope-profile-");
    await listen(path, (frame) => {
      const request = ScopeRuntimeRequestSchema.parse(frame);
      const response = capabilityResponse(request.requestId);
      if (response.type !== "capability.result" || !response.ok) return response;
      return {
        ...response,
        profile: { ...response.profile, ...replacement.profile },
      } as ScopeRuntimeResponse;
    });
    const client = createScopeRuntimeClient({
      socketPath: path,
      profileCatalog: catalog,
      timeoutMs: 1_000,
      createRequestId: () => REQUEST_ID,
    });

    await expect(client.refreshCapability()).resolves.toEqual({
      available: false,
      reason: "unsupported_profile",
    });
    await expect(client.createRuntime({
      scopeHandle: SCOPE_HANDLE,
      workload: "chat_ai",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
    })).rejects.toBeInstanceOf(ScopeRuntimeClientError);
    await client.close();
  });

  it("does not advertise the unproven terminal workload", async () => {
    const path = await socketPath("matrix-scope-workload-");
    await listen(path, (frame) => capabilityResponse(ScopeRuntimeRequestSchema.parse(frame).requestId));
    const client = createScopeRuntimeClient({
      socketPath: path,
      profileCatalog: catalog,
      timeoutMs: 1_000,
      createRequestId: () => REQUEST_ID,
    });
    await client.refreshCapability();

    await expect(client.createRuntime({
      scopeHandle: SCOPE_HANDLE,
      workload: "terminal",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
    })).rejects.toBeInstanceOf(ScopeRuntimeClientError);
    await client.close();
  });

  it("forwards the exact launch binding and accepts only an explicit matching Stop receipt", async () => {
    const path = await socketPath("matrix-scope-bound-");
    const binding = {
      ownerType: "organization" as const, ownerId: "org_fixture",
      scopeHandle: SCOPE_HANDLE, chatId: "chat_fixture", runId: "run_fixture",
    };
    const known = { runtimeHandle: RUNTIME_HANDLE, executionGeneration: "1" };
    let stopReply: "missing" | "running" | "wrong_generation" | "wrong_handle" | "stopped" = "missing";
    const server = await listen(path, (frame) => {
      const request = ScopeRuntimeRequestSchema.parse(frame);
      if (request.type === "capability.get") return capabilityResponse(request.requestId);
      const envelope = { version: 1 as const, type: "runtime.result" as const, requestId: request.requestId };
      if (request.type === "runtime.create") return { ...envelope, ok: true, ...known, state: "running" };
      expect(request.type).toBe("runtime.stop.bound");
      if (stopReply === "missing") return { ...envelope, ok: false, error: "runtime_not_found" };
      return { ...envelope, ok: true,
        runtimeHandle: stopReply === "wrong_handle" ? `runtime_${"f".repeat(32)}` : known.runtimeHandle,
        executionGeneration: stopReply === "wrong_generation" ? "2" : known.executionGeneration,
        state: stopReply === "running" ? "running" : "stopped" };
    });
    const client = createScopeRuntimeClient({ socketPath: path, profileCatalog: catalog, timeoutMs: 1_000 });
    await client.refreshCapability();
    await client.createRuntime({
      scopeHandle: SCOPE_HANDLE, workload: "chat_ai", adapterId: "claude-code",
      harnessVersion: "2.1.301", sandbox: sharedSandbox, binding,
    });
    expect(server.frames[1]).toMatchObject({ type: "runtime.create", binding });
    for (const invalid of ["missing", "running", "wrong_generation", "wrong_handle"] as const) {
      stopReply = invalid;
      await expect(client.stopBoundRuntime({ binding, known })).rejects.toMatchObject({ code: "runtime_unavailable" });
    }
    stopReply = "stopped";
    await expect(client.stopBoundRuntime({ binding, known })).resolves.toEqual({ ...known, state: "stopped" });
    expect(server.frames.at(-1)).toMatchObject({ type: "runtime.stop.bound", binding, known });
    await expect(client.stopBoundRuntime({ binding })).resolves.toEqual({ ...known, state: "stopped" });
    expect(server.frames.at(-1)).not.toHaveProperty("known");
    await client.close();
  });

  it("creates and stops by opaque handle without caller-controlled host configuration", async () => {
    const path = await socketPath("matrix-scope-operations-");
    let stopped = false;
    const server = await listen(path, (frame) => {
      const request = ScopeRuntimeRequestSchema.parse(frame);
      if (request.type === "capability.get") return capabilityResponse(request.requestId);
      if (request.type === "runtime.create") {
        return {
          version: 1,
          type: "runtime.result",
          requestId: request.requestId,
          ok: true,
          runtimeHandle: RUNTIME_HANDLE,
          executionGeneration: "1",
          state: "running",
        };
      }
      if (request.type === "runtime.chat") {
        return {
          version: 1,
          type: "runtime.chat.result",
          requestId: request.requestId,
          ok: true,
          runtimeHandle: request.runtimeHandle,
          executionGeneration: "1",
          text: "Scoped response",
        };
      }
      if (request.type !== "runtime.stop") throw new Error("Unexpected scope runtime request");
      if (stopped) {
        return { version: 1, type: "runtime.result", requestId: request.requestId,
          ok: false, error: "runtime_not_found" };
      }
      stopped = true;
      return {
        version: 1,
        type: "runtime.result",
        requestId: request.requestId,
        ok: true,
        runtimeHandle: request.runtimeHandle,
        executionGeneration: "1",
        state: "stopped",
      };
    });
    let sequence = 0;
    const client = createScopeRuntimeClient({
      socketPath: path,
      profileCatalog: catalog,
      timeoutMs: 1_000,
      createRequestId: () => sequence++ === 0
        ? REQUEST_ID
        : `018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d${sequence}`,
    });
    await client.refreshCapability();
    await expect(client.createRuntime({
      scopeHandle: SCOPE_HANDLE,
      workload: "chat_ai",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
      sandbox: sharedSandbox,
    })).resolves.toEqual({
      runtimeHandle: RUNTIME_HANDLE,
      executionGeneration: "1",
      state: "running",
    });
    await expect(client.runChat({
      runtimeHandle: RUNTIME_HANDLE,
      executionGeneration: "1",
      model: "claude-opus-4-6",
      prompt: "Summarize the visible shared discussion.",
    })).resolves.toEqual({
      runtimeHandle: RUNTIME_HANDLE,
      executionGeneration: "1",
      text: "Scoped response",
    });
    await expect(client.stopRuntime({ runtimeHandle: RUNTIME_HANDLE })).resolves.toEqual({
      runtimeHandle: RUNTIME_HANDLE,
      executionGeneration: "1",
      state: "stopped",
    });
    await expect(client.stopRuntime({ runtimeHandle: RUNTIME_HANDLE }))
      .rejects.toMatchObject({ code: "runtime_not_found" });
    expect(JSON.stringify(server.frames)).not.toMatch(/\/home|command|environment|unitProperties/);
    await client.close();
  });

  it("uses deadlines, survives a supervisor restart, and drains in-flight requests on shutdown", async () => {
    const path = await socketPath("matrix-scope-lifecycle-");
    const stalled = await listen(path, (_frame) => undefined);
    const client = createScopeRuntimeClient({
      socketPath: path,
      profileCatalog: catalog,
      timeoutMs: 20,
      createRequestId: () => REQUEST_ID,
    });

    await expect(client.refreshCapability()).resolves.toEqual({
      available: false,
      reason: "supervisor_unavailable",
    });
    await stalled.close();
    cleanup.pop();
    await listen(path, (frame) => capabilityResponse(ScopeRuntimeRequestSchema.parse(frame).requestId));
    await expect(client.refreshCapability()).resolves.toEqual(expect.objectContaining({ available: true }));

    const pending = client.refreshCapability();
    await client.close();
    await expect(pending).resolves.toEqual(expect.objectContaining({ available: false }));
    await expect(client.refreshCapability()).rejects.toBeInstanceOf(ScopeRuntimeClientError);
  });

  it("caps concurrent supervisor requests and drains the bounded set", async () => {
    const path = await socketPath("matrix-scope-capacity-");
    let capabilityServed = false;
    await listen(path, (frame) => {
      const request = ScopeRuntimeRequestSchema.parse(frame);
      if (!capabilityServed && request.type === "capability.get") {
        capabilityServed = true;
        return capabilityResponse(request.requestId);
      }
      return undefined;
    });
    let sequence = 0;
    const client = createScopeRuntimeClient({
      socketPath: path,
      profileCatalog: catalog,
      timeoutMs: 1_000,
      createRequestId: () => `018f0ce5-7b4a-7f95-a7c8-${String(sequence++).padStart(12, "0")}`,
    });
    await client.refreshCapability();

    const pending = Array.from({ length: 32 }, () => client.createRuntime({
      scopeHandle: SCOPE_HANDLE,
      workload: "chat_ai",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
      sandbox: sharedSandbox,
    }).catch((error: unknown) => error));
    await expect(client.createRuntime({
      scopeHandle: SCOPE_HANDLE,
      workload: "chat_ai",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
      sandbox: sharedSandbox,
    })).rejects.toMatchObject({ code: "client_capacity" });

    await client.close();
    await expect(Promise.all(pending)).resolves.toEqual(
      expect.arrayContaining([expect.any(ScopeRuntimeClientError)]),
    );
  });
});
