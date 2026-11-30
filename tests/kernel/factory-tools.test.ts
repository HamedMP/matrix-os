import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatrixDB } from "../../packages/kernel/src/db.js";
import {
  FACTORY_TOOL_NAMES,
  createFactoryProposalStore,
  factoryIpcToolNames,
  factoryKernelContext,
  factoryToolDefinitions,
  type FactoryKernelApi,
  type FactoryKernelBinding,
  type FactoryProposalStore,
} from "../../packages/kernel/src/tools/factory.js";

const sdk = vi.hoisted(() => ({
  createSdkMcpServer: vi.fn((config: unknown) => config),
  tool: vi.fn((name: string, _description: string, _schema: unknown, handler: unknown) => ({ name, handler })),
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => sdk);

const FACTORY_YAML = "schema: matrix.factory/v1\nid: matrix-os\n";

function fakeApi(overrides: Partial<FactoryKernelApi> = {}): FactoryKernelApi {
  return {
    overview: vi.fn(async () => ({ factories: [], roles: [], employees: [] })),
    describe: vi.fn(async () => ({ kind: "role" as const, id: "reviewer", version: 1, content: "role" })),
    propose: vi.fn(async () => ({ ok: true, issues: [], baseVersion: 1, diff: "--- v1\n+++ draft\n-a\n+b" })),
    save: vi.fn(async () => ({ ok: true as const, version: 2 })),
    history: vi.fn(async () => []),
    diff: vi.fn(async () => "--- v1\n+++ v2"),
    previewRestore: vi.fn(async () => ({ ok: true, issues: [], baseVersion: 3, diff: "--- v3\n+++ v1" })),
    restore: vi.fn(async () => ({ ok: true as const, version: 4 })),
    pinEmployee: vi.fn(async () => ({ ok: true as const, employee: { id: "emp_rexrex", roles: [{ roleId: "reviewer", roleVersion: 2 }] } })),
    message: vi.fn(async () => ({ ok: true as const, messageId: "msg_1", duplicate: false })),
    ...overrides,
  };
}

let turnCounter = 0;
/** A run's binding; each call is a new user turn unless the test passes the turnId of an earlier one. */
function binding(api: FactoryKernelApi, overrides: Partial<FactoryKernelBinding> = {}): FactoryKernelBinding {
  turnCounter += 1;
  return { api, principal: { kind: "owner", userId: "user_hamed" }, chatId: "chat_designer", turnId: `turn_${turnCounter}`, ...overrides };
}

/** One kernel turn: a fresh context over a shared, long-lived proposal store. */
function turn(value: FactoryKernelBinding, store: FactoryProposalStore) {
  const definitions = factoryToolDefinitions(factoryKernelContext(value, { proposals: store }));
  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const definition = definitions.find((candidate) => candidate.name === name);
    if (!definition) throw new Error(`missing ${name}`);
    const result = await definition.handler(definition.schema.parse(input));
    return { ...result, text: result.content.map((part) => part.text).join("\n") };
  };
  return { call, names: definitions.map((definition) => definition.name) };
}

function tokenFrom(text: string): string {
  const match = /"confirmationToken": "(fcp_[A-Za-z0-9_-]+)"/.exec(text);
  if (!match) throw new Error("no token");
  return match[1]!;
}

const reviewerChange = { kind: "role", id: "reviewer", content: "---\nschema: matrix.role/v1\n---\nInsist on tests." };

// Fault detected: the designer could save a factory or role the owner never agreed to, or a
// project member could change files or pins through Chat.
describe("factory designer tools", () => {
  it("has eight tools; a member principal gets only describe and message", () => {
    expect(FACTORY_TOOL_NAMES).toEqual([
      "factory_describe", "factory_propose", "factory_apply", "factory_history",
      "factory_diff", "factory_restore", "factory_employee_pin", "factory_message",
    ]);
    const store = createFactoryProposalStore();
    expect(turn(binding(fakeApi()), store).names).toEqual([...FACTORY_TOOL_NAMES]);
    const member = binding(fakeApi(), { principal: { kind: "member", userId: "user_nima" } });
    expect(turn(member, store).names).toEqual(["factory_describe", "factory_message"]);
    expect(factoryIpcToolNames(member)).toEqual(["mcp__matrix-os-ipc__factory_describe", "mcp__matrix-os-ipc__factory_message"]);
    expect(factoryIpcToolNames(undefined)).toEqual([]);
  });

  it("fails at registration when the binding is incomplete or names no valid principal", () => {
    expect(() => factoryKernelContext(binding({ ...fakeApi(), save: undefined } as never))).toThrow("FactoryBindingIncomplete");
    expect(() => factoryKernelContext(binding(fakeApi(), { principal: { kind: "admin", userId: "x" } as never }))).toThrow("FactoryBindingInvalid");
    expect(() => factoryKernelContext(binding(fakeApi(), { chatId: "../etc" }))).toThrow("FactoryBindingInvalid");
    expect(() => factoryKernelContext(binding(fakeApi(), { turnId: undefined as never }))).toThrow("FactoryBindingInvalid");
    expect(() => factoryKernelContext(binding(fakeApi(), { turnId: "turn 1\n" }))).toThrow("FactoryBindingInvalid");
  });

  // Fault detected: retrying a failed or stopped user turn starts a new kernel run that resumes
  // the same session, and that run could confirm the proposal the owner never answered.
  it("does not let a retried run of the same user turn confirm that turn's proposal", async () => {
    const api = fakeApi();
    const store = createFactoryProposalStore();
    const proposed = await turn(binding(api, { turnId: "turn_retried" }), store).call("factory_propose", { changes: [reviewerChange] });
    const token = tokenFrom(proposed.text);

    const retry = await turn(binding(api, { turnId: "turn_retried" }), store)
      .call("factory_apply", { confirmationToken: token, message: "Reviewer insists on tests" });
    expect(retry.isError).toBe(true);
    expect(api.save).not.toHaveBeenCalled();

    // The owner's answer is a new user turn, and the token still works there.
    const answered = await turn(binding(api, { turnId: "turn_answer" }), store)
      .call("factory_apply", { confirmationToken: token, message: "Reviewer insists on tests" });
    expect(answered.isError).toBeUndefined();
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it("refuses apply without a matching proposal and saves nothing", async () => {
    const api = fakeApi();
    const result = await turn(binding(api), createFactoryProposalStore()).call("factory_apply", {
      confirmationToken: "fcp_made_up_token_value", message: "Reviewer insists on tests",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("factory_propose");
    expect(api.save).not.toHaveBeenCalled();
  });

  it("saves a proposal only in a later turn of the same chat, once, from the version it was drafted on", async () => {
    const api = fakeApi();
    const store = createFactoryProposalStore();
    const first = turn(binding(api), store);
    const proposed = await first.call("factory_propose", { changes: [reviewerChange] });
    expect(api.propose).toHaveBeenCalledWith(reviewerChange);
    const token = tokenFrom(proposed.text);

    // Same turn: the owner has not answered yet.
    const sameTurn = await first.call("factory_apply", { confirmationToken: token, message: "Reviewer insists on tests" });
    expect(sameTurn.isError).toBe(true);
    expect(api.save).not.toHaveBeenCalled();

    // Another chat cannot use it.
    const elsewhere = await turn(binding(api, { chatId: "chat_other" }), store)
      .call("factory_apply", { confirmationToken: token, message: "x" });
    expect(elsewhere.isError).toBe(true);
    expect(api.save).not.toHaveBeenCalled();

    // The owner said yes: the next turn of the same chat applies it.
    const next = turn(binding(api), store);
    const applied = await next.call("factory_apply", { confirmationToken: token, message: "Reviewer insists on tests" });
    expect(applied.isError).toBeUndefined();
    expect(api.save).toHaveBeenCalledWith(reviewerChange, {
      message: "Reviewer insists on tests", author: "chat:chat_designer", baseVersion: 1,
    });
    expect(applied.text).toContain("\"version\": 2");

    const again = await next.call("factory_apply", { confirmationToken: token, message: "again" });
    expect(again.isError).toBe(true);
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it("returns no token for a draft with issues", async () => {
    const api = fakeApi({
      propose: vi.fn(async () => ({ ok: false, issues: [{ code: "stage_not_available", path: ["stages", 0, "kind"], message: "Later phase" }], baseVersion: null, diff: "" })),
    });
    const result = await turn(binding(api), createFactoryProposalStore()).call("factory_propose", {
      changes: [{ kind: "factory", id: "matrix-os", content: FACTORY_YAML }],
    });
    expect(result.text).toContain("stage_not_available");
    expect(result.text).not.toContain("fcp_");
  });

  it("restores only with a restore proposal, never with a save token", async () => {
    const api = fakeApi();
    const store = createFactoryProposalStore();
    const saveToken = tokenFrom((await turn(binding(api), store).call("factory_propose", { changes: [reviewerChange] })).text);
    const restoreToken = tokenFrom((await turn(binding(api), store).call("factory_propose", {
      restore: { kind: "role", id: "reviewer", version: 1 },
    })).text);
    const later = turn(binding(api), store);
    expect((await later.call("factory_restore", { confirmationToken: saveToken })).isError).toBe(true);
    const restored = await later.call("factory_restore", { confirmationToken: restoreToken });
    expect(restored.isError).toBeUndefined();
    expect(api.restore).toHaveBeenCalledWith("role", "reviewer", 1, { author: "chat:chat_designer", baseVersion: 3 });
  });

  it("refuses owner actions for a member even when handed the owner definitions' names", async () => {
    const api = fakeApi();
    const member = binding(api, { principal: { kind: "member", userId: "user_nima" } });
    const definitions = factoryToolDefinitions(factoryKernelContext(member), { includeOwnerTools: true });
    const pin = definitions.find((definition) => definition.name === "factory_employee_pin")!;
    const result = await pin.handler(pin.schema.parse({ employeeId: "emp_rexrex", roleId: "reviewer", roleVersion: 2 }));
    expect(result.isError).toBe(true);
    expect(api.pinEmployee).not.toHaveBeenCalled();
  });

  it("sends a member's message to a run as that member", async () => {
    const api = fakeApi();
    const member = binding(api, { principal: { kind: "member", userId: "user_nima" } });
    const result = await turn(member, createFactoryProposalStore()).call("factory_message", {
      card: "MOS-41", body: "Please also cover the empty state", clientMessageId: "req_message_0001",
    });
    expect(result.isError).toBeUndefined();
    expect(api.message).toHaveBeenCalledWith({
      target: { card: "MOS-41" }, body: "Please also cover the empty state", clientMessageId: "req_message_0001",
      principal: { kind: "member", userId: "user_nima" }, chatId: "chat_designer",
    });
  });

  it("maps a failed save to fixed copy without echoing server detail", async () => {
    const api = fakeApi({ save: vi.fn(async () => ({ ok: false as const, code: "revision_conflict", issues: [] })) });
    const store = createFactoryProposalStore();
    const token = tokenFrom((await turn(binding(api), store).call("factory_propose", { changes: [reviewerChange] })).text);
    const result = await turn(binding(api), store).call("factory_apply", { confirmationToken: token, message: "m" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("changed since");
  });
});

describe("IPC factory registration", () => {
  afterEach(() => vi.clearAllMocks());

  it("registers the factory tools only when the run carries a factory binding", async () => {
    const { createIpcServer } = await import("../../packages/kernel/src/ipc-server.js");
    await createIpcServer({} as MatrixDB, "/home/matrix/home");
    let config = sdk.createSdkMcpServer.mock.calls[0]?.[0] as { tools: Array<{ name: string }> };
    expect(config.tools.map((registered) => registered.name)).not.toContain("factory_describe");

    await createIpcServer({} as MatrixDB, "/home/matrix/home", undefined, undefined, undefined, undefined, undefined, binding(fakeApi()));
    config = sdk.createSdkMcpServer.mock.calls[1]?.[0] as { tools: Array<{ name: string }> };
    expect(config.tools.map((registered) => registered.name)).toEqual(expect.arrayContaining([...FACTORY_TOOL_NAMES]));

    await expect(createIpcServer({} as MatrixDB, "/home/matrix/home", undefined, undefined, undefined, undefined, undefined,
      binding({ ...fakeApi(), message: undefined } as never))).rejects.toThrow();
  });
});
