import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalPreviewDriveTurnBody, CanonicalCreateChatTurnRequestSchema } from "@matrix-os/contracts";
import {
  createManagedTerminalHeaders,
  createManagedTerminalReplyHeaders,
  createManagedTerminalVerifier,
  MANAGED_TERMINAL_NONCE_HEADER,
  MANAGED_TERMINAL_TIMESTAMP_HEADER,
  managedTerminalBodyDigest,
  managedWorkspaceIdFor,
  openManagedTerminalPayload,
  sealManagedTerminalPayload,
} from "@matrix-os/contracts/managed-terminal-proof";
import { MANAGED_TERMINAL_OWNER_GRANT_HEADER, MAX_MANAGED_TERMINAL_WIRE_BYTES, type ManagedTerminalTurnAuthority } from "@matrix-os/contracts/managed-terminal-control";
import { HERDR_TERMINAL_WORKSPACE_ID, TERMINAL_CONTROL_COMMAND } from "@matrix-os/contracts/herdr-terminals";
import { getUserMachine, insertUserMachine, updateUserMachine, type PlatformDB, type NewUserMachine } from "../../packages/platform/src/db.js";
import { buildPlatformSyncVerificationToken } from "../../packages/platform/src/platform-token.js";
import { createManagedTerminalControlRoutes } from "../../packages/platform/src/managed-terminal-control-routes.js";
import * as grantClaims from "../../packages/platform/src/managed-terminal-grant-claims.js";
import { createManagedTerminalOwnerProxy } from "../../packages/platform/src/managed-terminal-owner-proxy.js";
import { authenticatedManagedTerminalProxyProof } from "../../packages/platform/src/managed-terminal-owner-proof.js";
import { createApp } from "../../packages/platform/src/main.js";
import { createPrivatePreviewEligibility } from "../../packages/platform/src/private-preview-eligibility.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";
import { issueSyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { JWT_SECRET, stubOrchestrator } from "./proxy-routing-test-utils.js";
import type { ServerFeatureFlags } from "../../packages/platform/src/feature-flags/server-flags.js";

const platformSecret = "fixture-only-platform-signing-key";
const ownerId = "user_terminal_owner";
const source = { machineId: "managed-source", ownerId, runtimeSlot: "primary" };
const target = { machineId: "managed-target", ownerId, runtimeSlot: "dev" };
const terminal = { workspaceId: HERDR_TERMINAL_WORKSPACE_ID, tabId: "tt_00000000000000000000000000000042" };
const targetAction = {
  kind: "action" as const, targetMachineId: target.machineId, chatId: "chat_test", runId: "run_test",
  worktreeId: "wt_1111111111111111", ref: terminal, revision: "a".repeat(64), action: { action: "read" as const, lines: 40 },
};
const clientRequestId = "req_terminal";
const turnPath = "/api/chats/chat_test/turns";
const turn = {
  clientRequestId, baseRevision: 1, selection: { instanceId: "codex_default", model: "fixture" },
  interactionMode: "default", permissionMode: "full_access",
  executionRoot: { kind: "worktree", projectId: "proj_fixture", worktreeId: targetAction.worktreeId },
  parts: [{ type: "text", text: "Read terminal" }, { type: "invocation_reference", invocation: TERMINAL_CONTROL_COMMAND },
    { type: "resource_reference", resource: { id: managedWorkspaceIdFor(target.machineId) + ":" + terminal.tabId,
      label: "Test terminal", kind: "terminal_session", revision: targetAction.revision } }],
};
const env = { MATRIX_MANAGED_TERMINAL_CONTROL_ENABLED: "1" };
function terminalFlags(value: () => boolean | undefined, configured = true): ServerFeatureFlags {
  return {
    configured,
    evaluate: async (key, subject) => key === "managed-terminal-control" && subject.distinctId === ownerId ? value() : false,
    onFlagChange: () => () => undefined,
    shutdown: async () => undefined,
  };
}

const enabledFlags = terminalFlags(() => true);
const bodyDigest = managedTerminalBodyDigest(canonicalPreviewDriveTurnBody(CanonicalCreateChatTurnRequestSchema.parse(turn)));
let db: PlatformDB;
let action: typeof targetAction & { authority: ManagedTerminalTurnAuthority };
let now: number;

async function ownerGrant(epoch: number) {
  const proof = await authenticatedManagedTerminalProxyProof({
    request: new Request("https://app.matrix-os.com" + turnPath, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(turn),
    }),
    path: turnPath, method: "POST", platformSecret, now, serverFlags: enabledFlags,
    machine: {
      machineId: source.machineId, runtimeSlot: source.runtimeSlot, clerkUserId: ownerId, runtimeTokenEpoch: epoch,
      status: "running", activationState: "authorized", provisioningClass: "customer", deletedAt: null, accessClerkUserIds: [],
    },
    identity: {
      userId: ownerId, handle: "main-computer", source: "auth", sessionProvenance: "clerk-browser",
      verifiedHumanBrowserExpiresAt: Math.floor(now / 1000) + 3600,
    },
  });
  if (typeof proof !== "string") throw new Error("Fixture owner grant missing");
  return { proof, clientRequestId, bodyDigest };
}

function machine(values: Partial<NewUserMachine> & Pick<NewUserMachine, "machineId" | "handle" | "runtimeSlot">): NewUserMachine {
  return {
    clerkUserId: ownerId, status: "running", provisioningClass: "customer", activationState: "authorized",
    publicIPv4: "203.0.113.20", provisionedAt: new Date(now).toISOString(), ...values,
  };
}

function machineKey(record: typeof source | typeof target, handle: string, epoch = 1) {
  return buildPlatformSyncVerificationToken({ ...record, handle }, platformSecret, epoch);
}

function targetReply(init: RequestInit, value: unknown, status = 200) {
  const headers = new Headers(init.headers);
  const token = machineKey(target, "development-computer");
  const raw = sealManagedTerminalPayload(token, "target-response", JSON.stringify(value));
  return new Response(raw, {
    status,
    headers: createManagedTerminalReplyHeaders(token, raw, status,
      Number(headers.get(MANAGED_TERMINAL_TIMESTAMP_HEADER)), headers.get(MANAGED_TERMINAL_NONCE_HEADER)!),
  });
}

function routes(options: { privatePreviewEligibility?: NonNullable<
  Parameters<typeof createManagedTerminalControlRoutes>[0]["privatePreviewEligibility"]
> } = {}) {
  return createManagedTerminalControlRoutes({ db, platformSecret, env, serverFlags: enabledFlags, now: () => now, ...options });
}

function request(app: Pick<ReturnType<typeof routes>, "request">, input: unknown, options: {
  machine?: typeof source | typeof target;
  token?: string;
  issuedAt?: number;
  nonce?: string;
  mutate?: (body: string) => string;
} = {}) {
  const body = JSON.stringify({ source: options.machine ?? source, request: input });
  const headers = createManagedTerminalHeaders(options.token ?? machineKey(source, "main-computer"), "source", body, {
    issuedAt: options.issuedAt ?? now, nonce: options.nonce,
  });
  return { response: app.request("/internal/terminal-control", {
    method: "POST", body: options.mutate ? options.mutate(body) : body, headers,
  }), headers: new Headers(headers) };
}

describe("same-owner managed terminal broker", () => {
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    // Grant claims use PostgreSQL's clock, so anchor the fixture after setup.
    now = Date.now();
    await insertUserMachine(db, machine({ ...source, handle: "main-computer" }));
    await insertUserMachine(db, machine({ ...target, handle: "development-computer", publicIPv4: "203.0.113.21" }));
    action = { ...targetAction, authority: await ownerGrant(1) };
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await destroyTestPlatformDb(db);
  });

  it("lists only eligible same-owner Computers without a terminal grant or network request", async () => {
    await insertUserMachine(db, machine({
      machineId: "another-owner", handle: "other-computer", clerkUserId: "user_other", runtimeSlot: "primary",
      accessClerkUserIds: [ownerId],
    }));
    await insertUserMachine(db, machine({
      machineId: "awaits-activation", handle: "pending-computer", runtimeSlot: "pending", activationState: "awaiting_billing",
    }));
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const response = await request(routes(), { kind: "computers" }).response;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      computers: [{ machineId: target.machineId, name: "development-computer", runtimeSlot: "dev" }], partial: false,
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("runs through the composed Platform route and stays disabled without explicit opt-in", async () => {
    const app = (settings: NodeJS.ProcessEnv, serverFlags?: ServerFeatureFlags) => createApp({
      db, platformSecret, env: settings, serverFlags, orchestrator: stubOrchestrator(),
    });
    const proof = { issuedAt: Date.now() };
    const response = await request(app(env, enabledFlags), { kind: "computers" }, proof).response;
    expect(response.status).toBe(200);
    expect((await request(app({}, enabledFlags), { kind: "computers" }, proof).response).status).toBe(404);
    for (const flags of [undefined, terminalFlags(() => true, false), terminalFlags(() => undefined), terminalFlags(() => false)]) {
      const disabled = app(env, flags);
      expect((await request(disabled, { kind: "computers" }, proof).response).status).toBe(404);
      expect((await request(disabled, action, proof).response).status).toBe(404);
    }
    expect((await request(app({ ...env, MATRIX_PAID_BETA_ENTITLEMENT_STATUS: "disabled" }, enabledFlags),
      { kind: "computers" }, proof).response).status).toBe(403);
  });

  it("mints only from the real Web proxy and cancels the same run even before its first tool request", async () => {
    vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
    let rollout: boolean | undefined;
    const app = createApp({
      db, platformSecret, env: { ...env, PLATFORM_JWT_SECRET: JWT_SECRET }, orchestrator: stubOrchestrator(),
      serverFlags: terminalFlags(() => rollout),
    });
    let forwarded: string | null = null;
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      forwarded = new Headers(init.headers).get(MANAGED_TERMINAL_OWNER_GRANT_HEADER);
      return Response.json({}, { headers: { [MANAGED_TERMINAL_OWNER_GRANT_HEADER]: "credential_not_for_browser" } });
    });
    vi.stubGlobal("fetch", fetcher);
    const browserRequest = async (path: string, body: unknown, human: boolean) => {
      const { token } = await issueSyncJwt({
        secret: JWT_SECRET, clerkUserId: ownerId, handle: "main-computer", runtimeSlot: "primary",
        gatewayUrl: "https://app.matrix-os.com/vm/main-computer", sessionProvenance: human ? "clerk-browser" : "clerk-device",
        ...(human ? { verifiedHumanBrowser: true as const } : {}),
      });
      return app.request("https://app.matrix-os.com/vm/main-computer" + path, {
        method: "POST", body: JSON.stringify(body),
        headers: { host: "app.matrix-os.com", authorization: "Bearer " + token, "content-type": "application/json",
          [MANAGED_TERMINAL_OWNER_GRANT_HEADER]: "caller_provided_forgery" },
      });
    };
    expect((await browserRequest(turnPath, turn, true)).status).toBe(200);
    expect(forwarded).toBeNull();
    rollout = false;
    expect((await browserRequest(turnPath, turn, true)).status).toBe(200);
    expect(forwarded).toBeNull();
    rollout = true;
    expect((await browserRequest(turnPath, turn, false)).status).toBe(200);
    expect(forwarded).toBeNull();
    const response = await browserRequest(turnPath, turn, true);
    expect(response.status).toBe(200);
    expect(response.headers.has(MANAGED_TERMINAL_OWNER_GRANT_HEADER)).toBe(false);
    expect(forwarded).toMatch(/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/);
    const authority = { proof: forwarded!, clientRequestId, bodyDigest };
    rollout = false;
    const cancel = await browserRequest("/api/chats/chat_test/runs/run_test/cancel", { clientRequestId: "req_stop" }, true);
    expect(cancel.status).toBe(200);
    rollout = true;
    const denied = await request(app, { ...targetAction, authority }, { issuedAt: Date.now() }).response;
    expect(denied.status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it("forwards ordinary Web Chat Stop when the managed grant store is unavailable", async () => {
    vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
    const app = createApp({
      db, platformSecret, env: { ...env, PLATFORM_JWT_SECRET: JWT_SECRET }, orchestrator: stubOrchestrator(),
      serverFlags: enabledFlags,
    });
    const path = "/api/chats/chat_ordinary/runs/run_ordinary/cancel";
    const cancel = { clientRequestId: "req_stop" };
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(new URL(url).pathname).toBe(path);
      expect(init.method).toBe("POST");
      expect(await new Response(init.body).json()).toEqual(cancel);
      expect(new Headers(init.headers).has(MANAGED_TERMINAL_OWNER_GRANT_HEADER)).toBe(false);
      return Response.json({ cancellation: "aborted" });
    });
    vi.stubGlobal("fetch", fetcher);
    const { token } = await issueSyncJwt({
      secret: JWT_SECRET, clerkUserId: ownerId, handle: "main-computer", runtimeSlot: "primary",
      gatewayUrl: "https://app.matrix-os.com/vm/main-computer", sessionProvenance: "clerk-browser", verifiedHumanBrowser: true,
    });
    await db.executor.schema.alterTable("managed_terminal_grant_claims").renameTo("unavailable_grants").execute();
    const response = await app.request("https://app.matrix-os.com/vm/main-computer" + path, {
      method: "POST", body: JSON.stringify(cancel),
      headers: { host: "app.matrix-os.com", authorization: "Bearer " + token, "content-type": "application/json" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cancellation: "aborted" });
    expect(fetcher).toHaveBeenCalledOnce();

    const unavailable = await request(app, action, { issuedAt: Date.now() }).response;
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "unavailable" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("does not hold Web Chat Stop while the grant store is waiting to revoke", async () => {
    const sourceMachine = await getUserMachine(db, source.machineId);
    if (!sourceMachine) throw new Error("Missing source machine");
    const store = grantClaims.createManagedTerminalGrantClaims(db);
    const entered = Promise.withResolvers<void>();
    const stalled = Promise.withResolvers<void>();
    const revoke = vi.fn(() => {
      entered.resolve();
      return stalled.promise;
    });
    const createClaims = vi.spyOn(grantClaims, "createManagedTerminalGrantClaims").mockReturnValueOnce({ ...store, revoke });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const stop = createManagedTerminalOwnerProxy({ db, env, platformSecret });
    const path = "/api/chats/chat_ordinary/runs/run_ordinary/cancel";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let result: Awaited<ReturnType<typeof stop>> | undefined;
    const pending = stop({
      path, machine: sourceMachine, method: "POST",
      request: new Request("https://app.matrix-os.com" + path, {
        method: "POST", body: JSON.stringify({ clientRequestId: "req_stop" }),
        headers: { "content-type": "application/json" },
      }),
      identity: {
        userId: ownerId, handle: sourceMachine.handle, source: "auth", sessionProvenance: "clerk-browser",
        verifiedHumanBrowserExpiresAt: Math.floor(Date.now() / 1000) + 60,
      },
    }).then((value) => { result = value; });
    try {
      await entered.promise;
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(result).toBeNull();
    } finally {
      // A driver that rejects after the deadline must not cause an unhandled rejection.
      stalled.reject(new Error("late grant-store rejection"));
      await pending;
      vi.useRealTimers();
      warn.mockRestore();
      createClaims.mockRestore();
    }
  });

  it("re-signs the exact operation for the resolved target without relaying either credential", async () => {
    const targetVerifier = createManagedTerminalVerifier({ direction: "target", now: () => now });
    const targetToken = machineKey(target, "development-computer");
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.redirect).toBe("error");
      const forwarded = new Request("https://203.0.113.21/api/internal/terminal-control", init);
      const body = await forwarded.text();
      expect(targetVerifier(forwarded, targetToken, body)).toBeInstanceOf(AbortSignal);
      expect(forwarded.headers.has("authorization")).toBe(false);
      expect(body).not.toContain(action.runId);
      expect(forwarded.headers.has(MANAGED_TERMINAL_OWNER_GRANT_HEADER)).toBe(false);
      expect(JSON.parse(openManagedTerminalPayload(targetToken, "target", body)!)).toEqual({ source, target, request: targetAction });
      return targetReply(init, { result: { viewport: ["target output"], scrollback: [] } });
    });
    vi.stubGlobal("fetch", fetcher);
    const { response, headers } = request(routes(), action);
    const reply = await response;
    expect(await reply.json()).toEqual({ result: { viewport: ["target output"], scrollback: [] } });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://203.0.113.21:443/api/internal/terminal-control");
    const forwarded = new Headers(fetcher.mock.calls[0]?.[1].headers);
    expect(forwarded.get(MANAGED_TERMINAL_NONCE_HEADER)).toBe(headers.get(MANAGED_TERMINAL_NONCE_HEADER));
    expect(forwarded.get(MANAGED_TERMINAL_TIMESTAMP_HEADER)).toBe(headers.get(MANAGED_TERMINAL_TIMESTAMP_HEADER));
  });

  it("rejects stale epoch, slot, owner, altered requests, replay, and invalid actions before forwarding", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ result: {} }));
    vi.stubGlobal("fetch", fetcher);
    const app = routes();
    const nonce = randomUUID();
    expect((await request(app, action, { machine: { ...source, runtimeSlot: "other-slot" } }).response).status).toBe(401);
    expect((await request(app, action, { machine: { ...source, ownerId: "user_other" } }).response).status).toBe(401);
    expect((await request(app, action, { issuedAt: now - 60_000 }).response).status).toBe(401);
    expect((await request(app, action, { mutate: body => body.replace('"lines":40', '"lines":41') }).response).status).toBe(401);
    expect((await request(app, { ...action, action: { action: "run", argv: ["ls"] } }).response).status).toBe(400);
    await updateUserMachine(db, source.machineId, { runtimeTokenEpoch: 2 });
    expect((await request(app, action).response).status).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
    const token = machineKey(source, "main-computer", 2);
    const fresh = { ...action, authority: await ownerGrant(2) };
    await request(app, fresh, { token, nonce }).response;
    expect((await request(app, fresh, { token, nonce }).response).status).toBe(401);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("checks the latest target ownership, eligibility and entitlement on every operation", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const app = routes();
    await updateUserMachine(db, target.machineId, { clerkUserId: "user_other", accessClerkUserIds: [ownerId] });
    expect((await request(app, action).response).status).toBe(404);
    await updateUserMachine(db, target.machineId, { clerkUserId: ownerId, accessClerkUserIds: ["user_other"] });
    expect((await request(app, action).response).status).toBe(404);
    await updateUserMachine(db, target.machineId, { accessClerkUserIds: [], deletedAt: new Date(now).toISOString() });
    expect((await request(app, action).response).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("requires owner selection even when a caller can sign with the source runtime key", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const app = routes();
    expect((await request(app, targetAction).response).status).toBe(400);
    expect((await request(app, { ...action, authority: { ...action.authority, proof: "a." + "0".repeat(64) } }).response).status).toBe(403);
    expect((await request(app, { ...action, authority: { ...action.authority, clientRequestId: "req_other" } }).response).status).toBe(403);
    expect((await request(app, { ...action, authority: { ...action.authority, bodyDigest: "c".repeat(64) } }).response).status).toBe(403);
    expect((await request(app, { ...action, chatId: "chat_other" }).response).status).toBe(403);
    expect((await request(app, { ...action, revision: "b".repeat(64) }).response).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("returns a generic bounded failure without retrying an oversized or unavailable target response", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ result: "a".repeat(MAX_MANAGED_TERMINAL_WIRE_BYTES + 1) })))
      .mockResolvedValueOnce(Response.json({ error: "raw upstream error" }, { status: 504 }));
    vi.stubGlobal("fetch", fetcher);
    const app = routes();
    for (const status of [503, 409]) {
      const response = await request(app, action).response;
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error: "unavailable" });
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("returns actual target refusal while rejecting unsigned, replayed, or forged success", async () => {
    let previous: Response | undefined;
    const fetcher = vi.fn()
      .mockImplementationOnce(async (_url, init) => targetReply(init, { error: "user_input_required" }, 409))
      .mockImplementationOnce(async (_url, init) => {
        const signed = targetReply(init, { result: { exitCode: 20 } });
        previous = signed.clone();
        return new Response(JSON.stringify({ result: { exitCode: 0 } }), { headers: signed.headers });
      })
      .mockImplementationOnce(async () => previous)
      .mockResolvedValueOnce(Response.json({ result: { exitCode: 0 } }));
    vi.stubGlobal("fetch", fetcher);
    const app = routes();
    const refusal = await request(app, action).response;
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toEqual({ error: "user_input_required" });
    for (let index = 0; index < 3; index += 1) {
      const rejected = await request(app, action).response;
      expect(rejected.status).toBe(502);
      expect(await rejected.json()).toEqual({ error: "unavailable" });
    }
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("keeps owner-only Private Previews isolated from customer Computers and rechecks current eligibility", async () => {
    const preview = { machineId: "managed-preview", ownerId, runtimeSlot: "pv-3793-01234567" };
    const peer = { machineId: "managed-preview-peer", ownerId, runtimeSlot: "pv-3788-01234567" };
    for (const [record, sourcePr] of [[preview, 3793], [peer, 3788]] as const) {
      await insertUserMachine(db, machine({
        ...record, handle: record.runtimeSlot, provisioningClass: "private-preview", sourcePr,
        confirmedBundleVersion: "v2026.11.28-pr" + sourcePr + "-1-1-abcdef0",
      }));
    }
    let authorized = true;
    const eligibility = createPrivatePreviewEligibility({
      internalOrganizationId: "org_preview", now: () => new Date(now), isMember: async () => authorized,
    });
    const app = routes({ privatePreviewEligibility: eligibility });
    const options = { machine: preview, token: machineKey(preview, preview.runtimeSlot) };
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect((await request(app, action, options).response).status).toBe(404);
    expect(await (await request(app, { kind: "computers" }, options).response).json()).toEqual({
      computers: [{ machineId: peer.machineId, name: peer.runtimeSlot, runtimeSlot: peer.runtimeSlot }], partial: false,
    });
    const replacing = routes({ privatePreviewEligibility: async runtime => {
      if (runtime.machineId === peer.machineId) {
        await updateUserMachine(db, peer.machineId, { runtimeTokenEpoch: 2 });
      }
      return eligibility(runtime);
    } });
    expect((await request(replacing, { ...action, targetMachineId: peer.machineId }, options).response).status).toBe(404);
    authorized = false;
    expect((await request(app, { kind: "computers" }, options).response).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
