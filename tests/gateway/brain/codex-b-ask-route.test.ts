import { mkdtemp, mkdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { BrainAskResultSchema, BrainPrivacyFactsSchema } from "@matrix-os/contracts/brain";
import { createAppAiRouteRuntime } from "../../../packages/gateway/src/app-ai/runtime.js";
import { createKernelBrainAnswer } from "../../../packages/gateway/src/brain/ask/kernel-answer.js";
import type { BrainAnswerPort } from "../../../packages/gateway/src/brain/ask/service.js";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

// Codex P0-2: Ask sends vault snippets only to the owner's selected app-AI route, and the route the
// owner is shown is the route that receives them. The model is a stub HTTP endpoint behind the real
// app-AI runtime; a fault here would send snippets to a model the owner did not choose.

const json = (body: unknown) => JSON.stringify(body);
const SOURCE = "matrix_cloudflare";
const CHOSEN = "@cf/test/chosen-model";
const OTHER = "@cf/test/other-model";
const signal = () => AbortSignal.timeout(5_000);

describe("Codex review: Ask runs on the owner's selected app-AI route (P0-2)", () => {
  let aiHome: string;
  let h: BrainHarness | undefined;
  let activeModel: string | null;
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    Response.json({ choices: [{ finish_reason: "stop", message: { content: "Passport expires in March [1]." } }] }));
  const getCredential = vi.fn(async () => ({ token: "synthetic", relayBaseUrl: "https://relay.invalid" }));

  function canonical(): AiProviderSnapshotV3 {
    const fresh = { state: "ready", checkedAt: new Date().toISOString(), staleAfter: new Date(Date.now() + 60_000).toISOString() };
    return {
      instances: [{ id: "managed_instance", driverId: "kernel", accountId: null }],
      active: activeModel ? { providerInstanceId: "managed_instance", accessSourceId: SOURCE, modelId: activeModel } : {},
      accessSources: [{ id: SOURCE, ...fresh, eligibleModelIds: [CHOSEN, OTHER] }],
      models: [CHOSEN, OTHER].map((id) => ({ id, status: "current", eligibleAccessSourceIds: [SOURCE] })),
    } as unknown as AiProviderSnapshotV3;
  }
  const grant = (policy: unknown) => writeFile(join(aiHome, "system/app-ai.json"), JSON.stringify(policy));
  function port(): BrainAnswerPort {
    const appAi = createAppAiRouteRuntime({
      homePath: aiHome, ownerIds: ["owner"], providerSnapshotReader: { getSnapshot: async () => canonical() },
      fundedCredentialProvider: { enabled: true, getCredential } as never, fetchImpl: fetchImpl as never,
    });
    return createKernelBrainAnswer({ appAi: () => appAi });
  }
  async function seeded(answer: BrainAnswerPort, watchVault = true): Promise<BrainHarness> {
    h = await createBrainHarness({ answer, watchVault });
    await h.request("/notes", { method: "PUT", body: json({ path: "Areas/Travel.md", content: "# Travel\nMy passport expires in March 2027.", baseEtag: null }) });
    return h;
  }
  const ask = async (harness: BrainHarness) =>
    BrainAskResultSchema.parse(await (await harness.request("/ask", { method: "POST", body: json({ question: "passport" }) })).json());
  const sentBody = () => JSON.parse(fetchImpl.mock.calls[0]![1]!.body as string) as { model: string; messages: Array<{ role: string; content: string }> };

  beforeEach(async () => {
    aiHome = await mkdtemp(join(tmpdir(), "brain-ask-route-"));
    await mkdir(join(aiHome, "system"));
    activeModel = CHOSEN;
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await h?.close();
    h = undefined;
    await rm(aiHome, { recursive: true, force: true });
  });

  it("sends the snippets to the selected route's access source and model", async () => {
    await grant({ apps: [] });
    const result = await ask(await seeded(port()));
    expect(result.status).toBe("answered");
    expect(fetchImpl).toHaveBeenCalledOnce();
    // matrix_cloudflare is the chat-completions relay path; another access source would not land here.
    expect(String(fetchImpl.mock.calls[0]![0])).toBe("https://relay.invalid/v1/chat/completions");
    expect(sentBody().model).toBe(CHOSEN);
    expect(sentBody().messages.at(-1)!.content).toContain("My passport expires in March 2027.");
  });

  it("omits a vault note from the sources preview once its file is gone", async () => {
    const harness = await seeded(port(), false);
    const preview = () => harness.request("/ask/sources", { method: "POST", body: json({ question: "passport" }) });
    expect(await (await preview()).json()).toMatchObject({
      sources: [{ type: "note", path: "Areas/Travel.md" }],
    });
    await unlink(join(harness.home, "brain/Areas/Travel.md"));
    expect(await (await preview()).json()).toMatchObject({ sources: [] });
  });

  it("rechecks the vault after credential admission before sending the prompt", async () => {
    await grant({ apps: [] });
    const harness = await seeded(port(), false);
    getCredential.mockImplementationOnce(async () => {
      await writeFile(join(harness.home, "brain/Areas/Travel.md"), "# Travel\nPassport renewal complete.");
      return { token: "synthetic", relayBaseUrl: "https://relay.invalid" };
    });
    expect(await ask(harness)).toMatchObject({ status: "failed", answer: null, sources: [] });
    expect(getCredential).toHaveBeenCalledOnce();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("follows the owner's selection instead of a fixed model", async () => {
    await grant({ apps: [] });
    activeModel = OTHER;
    expect((await ask(await seeded(port()))).status).toBe("answered");
    expect(sentBody().model).toBe(OTHER);
  });

  it("uses the route the owner fixed for app AI over the active one", async () => {
    await grant({ apps: [], route: { harnessId: "matrix_ai", accountId: null, accessSourceId: SOURCE, modelId: OTHER } });
    expect((await ask(await seeded(port()))).status).toBe("answered");
    expect(sentBody().model).toBe(OTHER);
  });

  it("shows on the privacy page the route Ask completes on", async () => {
    await grant({ apps: [] });
    const harness = await seeded(port());
    const facts = BrainPrivacyFactsSchema.parse(await (await harness.request("/privacy")).json());
    const result = await ask(harness);
    expect(facts.askRoute?.label).toBe(`Matrix AI · ${CHOSEN}`);
    expect(result.route).toEqual({ label: facts.askRoute!.label });
    expect(facts.askRoute!.label).toContain(sentBody().model);
  });

  it("sends nothing when the selected route changes between describe and complete", async () => {
    await grant({ apps: [] });
    const real = port();
    const route = await real.describe(signal());
    expect(route.available).toBe(true);
    activeModel = OTHER;
    await expect(real.complete("prompt with snippets", signal(), route)).rejects.toThrow("BrainAskRouteUnavailable");
    expect(getCredential).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("answers failed, with the shown label, when the route changes during an ask", async () => {
    await grant({ apps: [] });
    const real = port();
    const switching: BrainAnswerPort = {
      describe: async (s) => { const route = await real.describe(s); activeModel = OTHER; return route; },
      complete: (prompt, s, route) => real.complete(prompt, s, route),
    };
    const result = await ask(await seeded(switching));
    expect(result).toMatchObject({ status: "failed", answer: null, route: { label: `Matrix AI · ${CHOSEN}` } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends nothing when the grant is revoked between describe and complete", async () => {
    await grant({ apps: [] });
    const real = port();
    const route = await real.describe(signal());
    await grant({ apps: ["brain"], builtIn: { brain: false } });
    await expect(real.complete("prompt with snippets", signal(), route)).rejects.toThrow("BrainAskRouteUnavailable");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends nothing without a route this adapter described", async () => {
    await grant({ apps: [] });
    const real = port();
    await expect(real.complete("prompt with snippets", signal())).rejects.toThrow("BrainAskRouteUnavailable");
    await expect(real.complete("prompt with snippets", signal(), { available: true, label: "Matrix AI", allowsGoogleData: false })).rejects.toThrow("BrainAskRouteUnavailable");
    await expect(real.complete("prompt with snippets", signal(), { available: false, label: "", allowsGoogleData: false, routeId: "x" })).rejects.toThrow("BrainAskRouteUnavailable");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ["the owner turned Brain Ask off", { apps: [], builtIn: { brain: false } }],
    ["Ask is off and only an installed app named brain is granted", { apps: ["brain"], builtIn: { brain: false } }],
    ["the policy is a legacy fixed-model one with no route", { apps: [], model: "claude-sonnet-5" }],
  ])("answers no_route when %s", async (_name, policy) => {
    await grant(policy);
    const real = port();
    expect(await real.describe(signal())).toMatchObject({ available: false });
    const harness = await seeded(real);
    expect(await ask(harness)).toMatchObject({ status: "no_route", route: null, answer: null });
    expect(BrainPrivacyFactsSchema.parse(await (await harness.request("/privacy")).json()).askRoute).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("answers no_route when Brain Ask is on but the owner has no selected route", async () => {
    await grant({ apps: [] });
    activeModel = null;
    expect(await ask(await seeded(port()))).toMatchObject({ status: "no_route", route: null });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("answers no_route when the app-AI policy cannot be read or app AI has not started", async () => {
    await writeFile(join(aiHome, "system/app-ai.json"), "not json");
    expect(await port().describe(signal())).toMatchObject({ available: false });
    const unstarted = createKernelBrainAnswer({ appAi: () => null });
    expect(await unstarted.describe(signal())).toMatchObject({ available: false });
    await expect(unstarted.complete("prompt", signal(), { available: true, label: "x", allowsGoogleData: false, routeId: "x" })).rejects.toThrow("BrainAskRouteUnavailable");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
