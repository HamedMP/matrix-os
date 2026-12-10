import { afterEach, describe, expect, it } from "vitest";
import { accountSettings, createChatSwitchWorld, switchCatalog } from "../fixtures/chat-account-switch";
import { runAccountView } from "../../packages/gateway/src/chat/run-account-proof";

// 5.5 mid-task switch, step 1 (ENG-771). User outcome: when a Chat run later stops at an
// account limit, Matrix knows which owner account, project and computer the run actually
// used, so an automatic switch can never act on a guessed or relabelled account.
// Faults caught: no account recorded; an account inferred from an unproven route (a
// native profile, a stale selected account); the run's project rewritten by a later move.
let world: Awaited<ReturnType<typeof createChatSwitchWorld>> | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

const catalog = switchCatalog([
  { id: "codex_default", driverKind: "codex" }, { id: "pi_default", driverKind: "pi" },
  { id: "matrix_pi_default", driverKind: "matrix_pi" },
]);

async function admit(instanceId: string, model: string, chatId = "chat_snapshot") {
  await world!.repository.create(world!.owner, { id: chatId, clientRequestId: `req_${chatId}`, title: "Snapshot", projectId: "project_alpha" });
  const admitted = await world!.orchestrator.admitTurn(world!.principal, world!.owner, chatId, {
    clientRequestId: `req_turn_${chatId}`, baseRevision: 0, parts: [{ type: "text", text: "Refactor the parser." }],
    selection: { instanceId, model }, interactionMode: "default", permissionMode: "supervised",
    executionRoot: { kind: "project", projectId: "project_alpha" },
  });
  await world!.orchestrator.drain();
  return admitted;
}

describe("run admission account snapshot", () => {
  it("records the account the saved route proves, the project and this computer's slot", async () => {
    world = await createChatSwitchWorld({ settings: accountSettings({ codex: "owner_openai_profile" }), catalog, drivers: ["codex", "pi", "matrix_pi"] });
    const admitted = await admit("codex_default", "gpt-5.6-sol");
    expect(await world.runRow(admitted.run.id)).toMatchObject({
      account_ref: "owner_codex", project_id: "project_alpha", runtime_slot: "primary",
    });
  });

  it("records Matrix AI credit for the managed Pi route", async () => {
    world = await createChatSwitchWorld({ settings: accountSettings({}), catalog, drivers: ["codex", "pi", "matrix_pi"] });
    const admitted = await admit("matrix_pi_default", "@cf/deepseek-ai/deepseek-v4.1-flash-1017");
    expect((await world.runRow(admitted.run.id)).account_ref).toBe("matrix-ai-credit");
  });

  it.each([
    ["a native harness profile, which names no account", accountSettings({ pi: "pi_native" }), "pi_default", "anthropic:claude-sonnet-5"],
    ["an unreadable Settings snapshot", new Error("settings store offline"), "codex_default", "gpt-5.6-sol"],
  ] as const)("records no account for %s", async (_case, settings, instanceId, model) => {
    world = await createChatSwitchWorld({ settings: accountSettings({}), catalog, drivers: ["codex", "pi", "matrix_pi"] });
    world.settings.set(settings);
    const admitted = await admit(instanceId, model);
    expect(admitted.admission).toBe("accepted");
    expect(await world.runRow(admitted.run.id)).toMatchObject({ account_ref: null, project_id: "project_alpha", runtime_slot: "primary" });
  });

  it("keeps the run's project when the Chat later moves to another project", async () => {
    world = await createChatSwitchWorld({ settings: accountSettings({ codex: "owner_openai_key" }), catalog, drivers: ["codex", "pi", "matrix_pi"] });
    const admitted = await admit("codex_default", "gpt-5.6-sol");
    const record = await world.repository.get(world.owner, "chat_snapshot");
    await world.repository.update(world.owner, "chat_snapshot", { baseRevision: record!.chat.revision, projectId: "project_beta" });
    expect((await world.repository.get(world.owner, "chat_snapshot"))!.projectId).toBe("project_beta");
    expect(await world.runRow(admitted.run.id)).toMatchObject({ account_ref: "owner_openai", project_id: "project_alpha" });
  });
});

describe("account proof", () => {
  it("proves nothing when the selected account no longer matches the route's account", () => {
    const settings = accountSettings({ codex: "owner_openai_profile" });
    const stale = { ...settings, harnesses: settings.harnesses.map((harness) => ({ ...harness, selectedAccountId: "owner_openai" })) };
    expect(runAccountView(settings).accountFor({ driverKind: "codex", id: "codex_default" })).toBe("owner_codex");
    expect(runAccountView(stale).accountFor({ driverKind: "codex", id: "codex_default" })).toBeNull();
    // Only the default instance follows the saved harness route.
    expect(runAccountView(settings).accountFor({ driverKind: "codex", id: "codex_other" })).toBeNull();
  });

  it("proves the native Codex login only while it is authenticated and its consent is ready", () => {
    const settings = accountSettings({ codex: "owner_openai_profile" });
    const unauthenticated = { ...settings, harnesses: settings.harnesses.map((harness) => ({ ...harness, authState: "unauthenticated" as const })) };
    const consentPending = { ...settings, accessSources: settings.accessSources.map((source) => source.id !== "owner_openai_profile" ? source
      : { ...source, readiness: { state: "auth_required" as const, checkedAt: null, staleAfter: null, action: "connect" as const, safeReason: "auth" as const } }) };
    expect(runAccountView(unauthenticated).accountFor({ driverKind: "codex", id: "codex_default" })).toBeNull();
    expect(runAccountView(consentPending).accountFor({ driverKind: "codex", id: "codex_default" })).toBeNull();
  });

  it("classifies the actual account kind from the login method, never a team seat", () => {
    const view = runAccountView(accountSettings({}));
    expect([view.kindOf("owner_claude_profile"), view.kindOf("owner_codex"), view.kindOf("owner_anthropic"),
      view.kindOf("matrix-ai-credit"), view.kindOf("unknown_account")])
      .toEqual(["personal_subscription", "personal_subscription", "api_key", "matrix_credit", null]);
  });
});
