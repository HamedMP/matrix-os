import { afterEach, describe, expect, it, vi } from "vitest";
import { registerComputeNodeOperations } from "../../packages/gateway/src/compute-nodes/operations.js";
import type { ComputeNodesService } from "../../packages/gateway/src/compute-nodes/service.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../packages/gateway/src/public-api/operation-handlers.js";
import { registerSetupImportOperations } from "../../packages/gateway/src/setup-import/operations.js";
import type { SetupImportService } from "../../packages/gateway/src/setup-import/service.js";

const OWNER = { userId: "user_owner", source: "jwt" as const };
const TOKEN = { userId: "user_owner", source: "api-token" as const };

function setup(flagOn = true) {
  const store = { lookup: vi.fn(async () => ({ userCode: "K7M4-P9Q2" })), decide: vi.fn(async () => ({ status: "approved", nodeId: "n1" })), list: vi.fn(async () => []) };
  const compute = { store, installCommand: vi.fn(), readiness: vi.fn() } as unknown as ComputeNodesService;
  const setupImport = { apply: vi.fn(async () => ({ id: "r" })), targets: vi.fn(async () => []) } as unknown as SetupImportService;
  registerComputeNodeOperations({ service: async () => compute, ownerIds: ["user_owner"], env: { NODE_ENV: "production" } });
  registerSetupImportOperations({ service: async () => setupImport, ownerIds: ["user_owner"], env: { NODE_ENV: "production" } });
  const lookup = createOperationHandlerLookup({ isEnabled: async () => flagOn });
  return { store, setupImport, call: (name: Parameters<typeof lookup>[0], principal: typeof OWNER | typeof TOKEN, input: unknown, app?: { identity: string; binding: string }) => lookup(name)!(principal, input, app) };
}

afterEach(() => clearOperationHandlers());

describe("section 87 operation gates", () => {
  it("answers unavailable while the flag is off", async () => {
    const { call } = setup(false);
    expect(await call("computeNodes.list", OWNER, {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  // Fault: an access token or an app approves a machine or starts an import.
  it("keeps approval and import to an interactive owner session", async () => {
    const { call, store, setupImport } = setup();
    expect(await call("computeNodes.enrollments.decide", TOKEN, { userCode: "K7M4-P9Q2", decision: "approve" })).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await call("computeNodes.enrollments.decide", OWNER, { userCode: "K7M4-P9Q2", decision: "approve" }, { identity: "app", binding: "some-app" })).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(store.decide).not.toHaveBeenCalled();
    expect(await call("setupImport.runs.apply", TOKEN, { runId: "r", choices: {}, vaultHandoff: false, baseRevision: 0 })).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(setupImport.apply).not.toHaveBeenCalled();
    expect(await call("computeNodes.enrollments.decide", OWNER, { userCode: "K7M4-P9Q2", decision: "approve" })).toEqual({ ok: true, result: { status: "approved", nodeId: "n1" } });
  });

  it("hides another user's resources and wraps lists", async () => {
    const { call } = setup();
    expect(await call("computeNodes.list", { userId: "user_other", source: "jwt" }, {})).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await call("computeNodes.list", TOKEN, {})).toEqual({ ok: true, result: { items: [] } });
  });

  it("rate-limits code lookups per owner", async () => {
    const { call } = setup();
    const replies = [];
    for (let index = 0; index < 31; index += 1) replies.push(await call("computeNodes.enrollments.lookup", OWNER, { userCode: "K7M4-P9Q2" }));
    expect(replies.at(-1)).toMatchObject({ ok: false, error: { code: "busy" } });
  });
});
