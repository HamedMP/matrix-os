import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFactoryRegistry, type FactoryRegistry } from "../../../packages/gateway/src/factory/files/registry.js";
import {
  createFactoryKernelAccess, createFactoryKernelBindings, type FactoryKernelBindingDeps,
} from "../../../packages/gateway/src/server/factory-kernel-bindings.js";
import {
  createFactoryProposalStore, factoryKernelContext, factoryToolDefinitions, type FactoryProposalStore,
} from "../../../packages/kernel/src/tools/factory.js";
import { createFactoryStoreFixture, employeeInput, type FactoryStoreFixture } from "./store/helpers.js";

const SHIPPED = join(import.meta.dirname, "../../../home/agents/roles");
const OWNER = { type: "personal", ownerId: "user_owner" };

let fx: FactoryStoreFixture;
let home: string;
let registry: FactoryRegistry;
let proposals: FactoryProposalStore;
let deps: FactoryKernelBindingDeps;

beforeEach(async () => {
  fx = await createFactoryStoreFixture();
  home = await mkdtemp(join(tmpdir(), "factory-designer-"));
  registry = createFactoryRegistry({ homePath: home, store: fx.store, shippedRolesDir: SHIPPED, log: () => undefined });
  proposals = createFactoryProposalStore();
  deps = {
    registry, repository: fx.store, threads: null,
    resolveCardRun: vi.fn(async () => null), memberCanReach: vi.fn(async () => false), publish: vi.fn(),
  };
});
afterEach(async () => {
  await fx.destroy();
  await rm(home, { recursive: true, force: true });
});

type TurnInput = Omit<Parameters<ReturnType<typeof createFactoryKernelBindings>>[0], "turnId"> & { turnId?: string };
let turnCounter = 0;

/** One kernel run over the real gateway binding; a new user turn unless the test names an earlier one. */
async function turn(input: TurnInput = { owner: OWNER, chatId: "chat_designer" }) {
  turnCounter += 1;
  const binding = await createFactoryKernelBindings(deps)({ ...input, turnId: input.turnId ?? `turn_${turnCounter}` });
  if (!binding) throw new Error("no binding");
  const definitions = factoryToolDefinitions(factoryKernelContext(binding as never, { proposals }));
  return async (name: string, args: Record<string, unknown> = {}) => {
    const definition = definitions.find((candidate) => candidate.name === name);
    if (!definition) return { isError: true as const, text: `not registered: ${name}` };
    const result = await definition.handler(definition.schema.parse(args));
    return { ...result, text: result.content.map((part) => part.text).join("\n") };
  };
}

const token = (text: string) => /"confirmationToken": "(fcp_[A-Za-z0-9_-]+)"/.exec(text)![1]!;

// Fault detected: a designer change reached the owner's files without their confirmation, a
// confirmed change did not become the next version, or a pin moved to a version that does not exist.
describe("factory designer binding", () => {
  it("proposes a role change as a diff against the shipped role and saves it as v2 only after a later turn", async () => {
    const shipped = (await registry.getRole("reviewer"))!;
    expect(shipped.version).toBe(1);
    const changed = shipped.content.replace("## What to look for", "## What to look for\n\n- Insist on tests for every change.");

    const first = await turn();
    const proposed = await first("factory_propose", { changes: [{ kind: "role", id: "reviewer", content: changed }] });
    expect(proposed.text).toContain("+- Insist on tests for every change.");
    expect(proposed.text).toContain("reviewer v1");
    expect((await registry.getRole("reviewer"))!.version).toBe(1);

    const applied = await (await turn())("factory_apply", { confirmationToken: token(proposed.text), message: "Reviewer insists on tests" });
    expect(applied.isError).toBeUndefined();
    const served = (await registry.getRole("reviewer"))!;
    expect([served.version, served.content]).toEqual([2, changed]);
    expect(await readFile(join(home, "agents/roles/reviewer.md"), "utf8")).toBe(changed);
    expect((await registry.history("role", "reviewer"))[0]).toMatchObject({ version: 2, author: "chat:chat_designer", message: "Reviewer insists on tests" });
    expect(deps.publish).toHaveBeenCalledWith(expect.objectContaining({ type: "files.updated", kind: "role", id: "reviewer", version: 2 }));
  });

  it("reports schema issues with paths and returns no token for an invalid draft", async () => {
    const proposed = await (await turn())("factory_propose", {
      changes: [{ kind: "factory", id: "matrix-os", content: "schema: matrix.factory/v1\nid: matrix-os\nunknown: 1\n" }],
    });
    expect(proposed.text).toContain("\"ok\": false");
    expect(proposed.text).toContain("\"path\"");
    expect(proposed.text).not.toContain("fcp_");
  });

  it("accepts one proposal with a new role and a factory that uses it, and saves both after confirmation", async () => {
    const reviewer = (await registry.getRole("reviewer"))!;
    const role = reviewer.content.replace("id: reviewer", "id: qa-reviewer").replace("name: Reviewer", "name: QA Reviewer");
    const template = await readFile(join(import.meta.dirname, "../../../home/agents/factories/_template.yaml"), "utf8");
    const factory = template.replace("role: reviewer", "role: qa-reviewer");
    expect(factory).toContain("role: qa-reviewer");

    const proposed = await (await turn())("factory_propose", {
      changes: [{ kind: "factory", id: "matrix-os", content: factory }, { kind: "role", id: "qa-reviewer", content: role }],
    });
    expect(proposed.text).toContain("\"ok\": true");
    expect(proposed.text).not.toContain("unknown_role");

    const applied = await (await turn())("factory_apply", { confirmationToken: token(proposed.text), message: "Add QA reviewer" });
    expect(applied.isError).toBeUndefined();
    expect((await registry.getRole("qa-reviewer"))?.version).toBe(1);
    expect((await registry.getFactory("matrix-os"))?.content).toBe(factory);
  });

  it("refuses a confirmed save when the file changed after the proposal", async () => {
    const shipped = (await registry.getRole("engineer"))!;
    const proposed = await (await turn())("factory_propose", { changes: [{ kind: "role", id: "engineer", content: `${shipped.content}\nDraft A.\n` }] });
    await registry.saveRole("engineer", `${shipped.content}\nSomeone else.\n`, { message: "Other edit", author: "user:user_owner" });
    const applied = await (await turn())("factory_apply", { confirmationToken: token(proposed.text), message: "Draft A" });
    expect(applied.isError).toBe(true);
    expect(applied.text).toContain("changed since");
    expect((await registry.getRole("engineer"))!.content).toContain("Someone else.");
  });

  it("restores an old version as the newest after confirmation", async () => {
    const shipped = (await registry.getRole("reviewer"))!;
    await registry.saveRole("reviewer", `${shipped.content}\nv2\n`, { message: "v2", author: "user:user_owner" });
    const proposed = await (await turn())("factory_propose", { restore: { kind: "role", id: "reviewer", version: 1 } });
    const restored = await (await turn())("factory_restore", { confirmationToken: token(proposed.text) });
    expect(restored.isError).toBeUndefined();
    const served = (await registry.getRole("reviewer"))!;
    expect([served.version, served.content]).toEqual([3, shipped.content]);
  });

  // Fault detected: retrying the user turn that drafted a restore resumed the agent in a new kernel
  // run, and that run restored the old version before the owner answered.
  it("refuses a restore from a retried run of the turn that proposed it", async () => {
    const shipped = (await registry.getRole("reviewer"))!;
    await registry.saveRole("reviewer", `${shipped.content}\nv2\n`, { message: "v2", author: "user:user_owner" });
    const proposed = await (await turn({ owner: OWNER, chatId: "chat_designer", turnId: "turn_retried" }))(
      "factory_propose", { restore: { kind: "role", id: "reviewer", version: 1 } });
    const retried = await (await turn({ owner: OWNER, chatId: "chat_designer", turnId: "turn_retried" }))(
      "factory_restore", { confirmationToken: token(proposed.text) });
    expect(retried.isError).toBe(true);
    expect((await registry.getRole("reviewer"))!.version).toBe(2);
  });

  // Fault detected: a save landing between factory_propose(restore) and factory_restore was overwritten.
  it("refuses a confirmed restore when the file changed since the proposal", async () => {
    const shipped = (await registry.getRole("reviewer"))!;
    await registry.saveRole("reviewer", `${shipped.content}\nv2\n`, { message: "v2", author: "user:user_owner" });
    const proposed = await (await turn())("factory_propose", { restore: { kind: "role", id: "reviewer", version: 1 } });
    await registry.saveRole("reviewer", `${shipped.content}\nv3\n`, { message: "v3", author: "user:user_owner" });
    const restored = await (await turn())("factory_restore", { confirmationToken: token(proposed.text) });
    expect([restored.isError, restored.text]).toEqual([true, expect.stringContaining("changed since")]);
    expect((await registry.getRole("reviewer"))!.content).toBe(`${shipped.content}\nv3\n`);
  });

  it("moves an employee's pin to an existing role version and refuses a missing one", async () => {
    await registry.getRole("engineer");
    await fx.store.createEmployee(employeeInput("emp_rex000001", "rex"));
    const engineer = (await registry.getRole("engineer"))!;
    await registry.saveRole("engineer", `${engineer.content}\nv2\n`, { message: "v2", author: "user:user_owner" });
    const call = await turn();
    expect((await call("factory_employee_pin", { employeeId: "emp_rex000001", roleId: "engineer", roleVersion: 9 })).isError).toBe(true);
    const pinned = await call("factory_employee_pin", { employeeId: "emp_rex000001", roleId: "engineer", roleVersion: 2 });
    expect(pinned.isError).toBeUndefined();
    expect(await fx.store.listEmployeeRoles(["emp_rex000001"])).toEqual([expect.objectContaining({ role_id: "engineer", role_version: 2 })]);
    expect((await call("factory_employee_pin", { employeeId: "emp_rex000001", roleId: "reviewer", roleVersion: 1 })).text).toContain("does not hold");
  });

  it("gives a member only describe and message, and sends the message as that member when the project is reachable", async () => {
    const receiveMessage = vi.fn(async () => ({ ok: true as const, message: { id: "msg_abc123" } as never, duplicate: false, handling: "agent" as const, reply: null }));
    deps.threads = { receiveMessage };
    deps.resolveCardRun = vi.fn(async () => "run_abcdef12");
    const member = await turn({ owner: OWNER, chatId: "chat_member", principal: { kind: "member", userId: "user_nima" } });
    expect((await member("factory_propose", { restore: { kind: "role", id: "reviewer", version: 1 } })).text).toContain("not registered");

    const refused = await member("factory_message", { card: "MOS-41", body: "Cover the empty state", clientMessageId: "req_msg_00001" });
    expect(refused.isError).toBe(true);
    expect(receiveMessage).not.toHaveBeenCalled();

    deps.memberCanReach = vi.fn(async () => true);
    const sent = await (await turn({ owner: OWNER, chatId: "chat_member", principal: { kind: "member", userId: "user_nima" } }))(
      "factory_message", { card: "MOS-41", body: "Cover the empty state", clientMessageId: "req_msg_00001" });
    expect(sent.isError).toBeUndefined();
    expect(receiveMessage).toHaveBeenCalledWith({
      runId: "run_abcdef12", channel: "chat", sourceId: "chat_member:req_msg_00001",
      author: "user:user_nima", member: true, body: "Cover the empty state",
    });
  });

  it("gives no binding before the factory is bound or to a non-personal run without a principal", async () => {
    const access = createFactoryKernelAccess();
    expect(await access.kernelBinding({ owner: OWNER, chatId: "chat_x", turnId: "turn_x" })).toBeNull();
    access.bind(createFactoryKernelBindings(deps));
    expect(await access.kernelBinding({ owner: { type: "org", ownerId: "org_1" }, chatId: "chat_x", turnId: "turn_x" })).toBeNull();
    expect(await access.kernelBinding({ owner: OWNER, chatId: "chat_x", turnId: "" })).toBeNull();
    expect(await access.kernelBinding({ owner: OWNER, chatId: "chat_x", turnId: "turn_x" })).toMatchObject({
      principal: { kind: "owner", userId: "user_owner" }, chatId: "chat_x", turnId: "turn_x",
    });
    expect(() => access.bind(createFactoryKernelBindings(deps))).toThrow();
  });
});
