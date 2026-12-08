import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { createAppAiRouteRuntime, type AppAiRouteRuntime } from "../../../packages/gateway/src/app-ai/runtime.js";
import { generateChatGptPlanAppText } from "../../../packages/gateway/src/app-ai/chatgpt-plan-completion.js";
import { projectChatGptPlanSnapshot } from "../../../packages/gateway/src/app-ai/chatgpt-plan-projection.js";
import { createKernelBrainAnswer } from "../../../packages/gateway/src/brain/ask/kernel-answer.js";
import { deliveryFixture } from "../bots/chatgpt-plan-delivery-support.js";
import { createBrainHarness, OWNER } from "./brain-test-support.js";

it.each([true, false])("checks only dispatched notes during funded admission (edited note in prompt: %s)", async (inPrompt) => {
  let runtime: AppAiRouteRuntime | null = null;
  const h = await createBrainHarness({ answer: createKernelBrainAnswer({ appAi: () => runtime }), watchVault: false, installApps: false });
  const path = "Inbox/Plans.md";
  const excluded = "Inbox/Personal.md";
  const modelId = "@cf/test/chosen-model";
  const accessSourceId = "matrix_cloudflare";
  const fetchImpl = vi.fn(async () => Response.json({ choices: [{ finish_reason: "stop", message: { content: "Monday [1]." } }] }));
  const admitted = vi.fn(async () => writeFile(join(h.home, "brain", inPrompt ? path : excluded), "Plans changed."));
  try {
    runtime = createAppAiRouteRuntime({
      homePath: h.home, ownerIds: [OWNER], fetchImpl,
      providerSnapshotReader: { getSnapshot: async () => ({
        instances: [{ id: "managed_instance", driverId: "kernel", accountId: null }],
        active: { providerInstanceId: "managed_instance", accessSourceId, modelId },
        accessSources: [{ id: accessSourceId, state: "ready", checkedAt: new Date().toISOString(),
          staleAfter: new Date(Date.now() + 60_000).toISOString(), eligibleModelIds: [modelId] }],
        models: [{ id: modelId, status: "current", eligibleAccessSourceIds: [accessSourceId] }],
      }) as unknown as AiProviderSnapshotV3 },
      fundedCredentialProvider: { enabled: true, getCredential: async () => ({ token: "fixture", relayBaseUrl: "https://relay.invalid" }) } as never,
      fundedAdmission: { close() {}, async run(_input, attempt) {
        await admitted();
        const result = await attempt();
        if (result.kind !== "done") throw new Error("Unexpected busy response");
        return result.value;
      } },
    });
    const vault = h.brain.runtime!.vault;
    await vault.write({ path, baseEtag: null, content: "Departure Monday. [[Personal]]" });
    await vault.write({ path: excluded, baseEtag: null, content: "Private departure details." });
    await h.db.updateTable("brain_items").set({ google_origin: true }).where("path", "=", excluded).execute();
    const result = await (await h.request("/ask", { method: "POST", body: JSON.stringify({ question: "departure", scope: { kind: "note", path } }) })).json();
    expect(admitted).toHaveBeenCalledOnce();
    expect(result.scope.droppedGoogle).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(inPrompt ? 0 : 1);
    expect(result.status).toBe(inPrompt ? "failed" : "answered");
  } finally { await h.close(); }
});

it("checks prompt freshness after the connected peer's final authorization", async () => {
  const f = await deliveryFixture();
  const sourceId = "matrix_chatgpt_plan";
  const route = { harnessId: sourceId, accessSourceId: sourceId, accountId: f.snapshot.accountId, modelId: "gpt-server" };
  let fresh = true;
  const authorize = f.peers.revalidate.bind(f.peers);
  const infer = f.peers.infer.bind(f.peers);
  vi.spyOn(f.peers, "infer").mockImplementationOnce(async function (...args) {
    // The selection was valid at the outer App AI check. It changes inside the peer's admission.
    vi.spyOn(f.peers, "revalidate").mockImplementationOnce(async (...authArgs) => {
      const allowed = await authorize(...authArgs);
      fresh = false;
      return allowed;
    });
    return infer(...args);
  });
  try {
    const canonical = projectChatGptPlanSnapshot({ contractVersion: 3, revision: 0, refreshedAt: new Date().toISOString(),
      accessSources: [], accounts: [], drivers: [], instances: [], models: [], active: { providerInstanceId: null, accessSourceId: null, modelId: null } },
    await f.peers.observe("owner"));
    const completion = generateChatGptPlanAppText({ ownerId: "owner", app: "brain", route, authority: f.peers, canonical,
      prompt: "Earlier note contents", signal: AbortSignal.timeout(5000), revalidate: async () => fresh });
    const outcome = await Promise.race([completion.then(() => "answered", () => "refused"),
      f.peers.poll("owner", f.session).then(() => "enqueued")]);
    expect(fresh).toBe(false);
    expect(outcome).toBe("refused");
  } finally { await f.close(); }
});
