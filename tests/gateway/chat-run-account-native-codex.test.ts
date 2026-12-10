import { afterEach, describe, expect, it } from "vitest";
import { createChatSwitchWorld, accountSettings, switchCatalog } from "../fixtures/chat-account-switch";
import { createNativeCodexSettings, NATIVE_CODEX_ACCOUNT_ID, NATIVE_CODEX_MODEL, PI_KEY_ACCOUNT_ID } from "../fixtures/native-codex-settings";
import { createChatRunAccountProof, proveRunAccount } from "../../packages/gateway/src/chat/run-account-proof";

// 5.5 mid-task switch (ENG-771), QA receipt #24e. User outcome: when a Codex Chat on the
// owner's own ChatGPT login hits its usage limit, Matrix knows which pool member ran out,
// so the owner's saved automatic switch can act. Fault caught: run admission read Settings
// without the native Codex identity, the projector (correctly) kept the unproven native
// harness closed, and every native Codex run was recorded with no account.
// Real Settings store and projector; only the native identity reader is fake.
let settings: Awaited<ReturnType<typeof createNativeCodexSettings>> | undefined;
let world: Awaited<ReturnType<typeof createChatSwitchWorld>> | undefined;
afterEach(async () => {
  await world?.close(); world = undefined;
  await settings?.close(); settings = undefined;
});

const catalog = switchCatalog([{ id: "codex_default", driverKind: "codex" }, { id: "pi_default", driverKind: "pi" }]);

async function admitCodex(orchestrator?: Parameters<typeof createChatSwitchWorld>[0]["orchestrator"]) {
  world = await createChatSwitchWorld({ settings: accountSettings({}), catalog, drivers: ["codex", "pi"], harnessSettings: settings!.store,
    ...(orchestrator ? { orchestrator } : {}) });
  await world.repository.create(world.owner, { id: "chat_native", clientRequestId: "req_native", title: "Native", projectId: "project_alpha" });
  const admitted = await world.orchestrator.admitTurn(world.principal, world.owner, "chat_native", {
    clientRequestId: "req_native_turn", baseRevision: 0, parts: [{ type: "text", text: "Refactor the parser." }],
    selection: { instanceId: "codex_default", model: NATIVE_CODEX_MODEL }, interactionMode: "default", permissionMode: "supervised",
    executionRoot: { kind: "project", projectId: "project_alpha" },
  });
  await world.orchestrator.drain();
  return { admitted, row: await world.runRow(admitted.run.id) };
}

describe("native Codex run account", () => {
  it("records the owner's canonical Codex account for a run on their consented ChatGPT login", async () => {
    settings = await createNativeCodexSettings();
    const { admitted, row } = await admitCodex();
    expect(admitted.admission).toBe("accepted");
    expect(row.account_ref).toBe(NATIVE_CODEX_ACCOUNT_ID);
    // The proof read identity only: no allowance (usage) probe on the send path.
    expect(settings.reads.length).toBeGreaterThan(0);
    expect(settings.reads.every((read) => read.includeUsage !== true)).toBe(true);
  });

  it("classifies the native login as a personal subscription and keeps API-key routes as they were", async () => {
    settings = await createNativeCodexSettings();
    const view = await createChatRunAccountProof(settings.store).read({ nativeAccountHarness: "codex" });
    expect(view.accountFor({ driverKind: "codex", id: "codex_default" })).toBe(NATIVE_CODEX_ACCOUNT_ID);
    expect(view.kindOf(NATIVE_CODEX_ACCOUNT_ID)).toBe("personal_subscription");
    expect(view.accountFor({ driverKind: "pi", id: "pi_default" })).toBe(PI_KEY_ACCOUNT_ID);
    expect(view.kindOf(PI_KEY_ACCOUNT_ID)).toBe("api_key");
  });

  it.each([
    ["the login has no saved consent", { consent: false }, "signed_in"],
    ["the owner is signed out of Codex", {}, "signed_out"],
    ["the native identity read fails", {}, "fails"],
  ] as const)("records no account when %s, and still admits the turn", async (_case, options, identity) => {
    settings = await createNativeCodexSettings(options);
    settings.setIdentity(identity);
    const { admitted, row } = await admitCodex();
    expect(admitted.admission).toBe("accepted");
    expect(row.account_ref).toBeNull();
  });

  it("never blocks admission on a slow native identity read: the run is recorded unverified", async () => {
    settings = await createNativeCodexSettings();
    settings.setIdentity("hangs");
    const proof = createChatRunAccountProof(settings.store, { nativeIdentityTimeoutMs: 50 });
    const startedAt = Date.now();
    await expect(proveRunAccount(proof, { driverKind: "codex", id: "codex_default" })).resolves.toBeNull();
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("overlaps a slow identity read with the rest of admission instead of adding it to the send", async () => {
    settings = await createNativeCodexSettings();
    const identity = settings.slowIdentity();
    // The Project workspace resolves only once the identity read is in flight, and the identity
    // read finishes only after that work ran. Admission costs ~max(read, other work), not their
    // sum. The timer only ends the failing (serial) case; the passing path never waits on it.
    let overlapped = false;
    let guard: ReturnType<typeof setTimeout> | undefined;
    const root = { ref: { kind: "project" as const, projectId: "project_alpha" }, fingerprint: "a".repeat(64),
      primaryWorkspaceRoot: "/safe/project", projectSlug: "project_alpha" };
    const { admitted, row } = await admitCodex({ executionRoots: {
      resolve: async () => {
        overlapped = await Promise.race([identity.started.then(() => true),
          new Promise<false>((resolve) => { guard = setTimeout(() => resolve(false), 1_000); })]);
        clearTimeout(guard);
        identity.release();
        return root;
      },
      revalidate: async () => root,
    } });
    expect(overlapped).toBe(true);
    expect(admitted.admission).toBe("accepted");
    expect(row.account_ref).toBe(NATIVE_CODEX_ACCOUNT_ID);
  });

  it("admits the turn unverified when the identity read hangs past the bound", async () => {
    settings = await createNativeCodexSettings();
    settings.setIdentity("hangs");
    const { admitted, row } = await admitCodex({ runAccounts: createChatRunAccountProof(settings.store, { nativeIdentityTimeoutMs: 50 }) });
    expect(admitted.admission).toBe("accepted");
    expect(row.account_ref).toBeNull();
  });

  it("does not observe native identity for runs on other harnesses", async () => {
    settings = await createNativeCodexSettings();
    settings.setIdentity("hangs");
    await expect(proveRunAccount(createChatRunAccountProof(settings.store, { nativeIdentityTimeoutMs: 50 }),
      { driverKind: "pi", id: "pi_default" })).resolves.toBe(PI_KEY_ACCOUNT_ID);
    expect(settings.reads).toEqual([]);
  });
});
