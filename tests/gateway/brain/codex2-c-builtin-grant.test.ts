import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { createAppAiRouteRuntime, createRuntimeAppAiRoutes, isAppAiAllowed } from "../../../packages/gateway/src/app-ai/runtime.js";
import { createKernelBrainAnswer } from "../../../packages/gateway/src/brain/ask/kernel-answer.js";

vi.mock("../../../packages/gateway/src/request-principal.js", () => ({ requireRequestPrincipal: () => ({ userId: "owner" }) }));

// Codex round 2, P0-3 and the 2026-12-08 decision: built-in Brain Ask has its own grant
// (`builtIn.brain` in system/app-ai.json, on unless the owner turns it off). An installed app is
// identified by its slug, so an app named `brain` must get nothing from that grant, and Brain must
// get nothing from an app grant named `brain`. A fault here hands the owner's AI route to an
// unrelated app, or keeps Ask running after the owner turned it off.

const SOURCE = "matrix_cloudflare";
const MODEL = "@cf/test/model-a";
const ROUTE = { harnessId: "matrix_ai", accountId: null, accessSourceId: SOURCE, modelId: MODEL };
let home: string;
const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
  Response.json({ choices: [{ finish_reason: "stop", message: { content: "result" } }] }));

function canonical(): AiProviderSnapshotV3 {
  return {
    instances: [{ id: "managed_instance", driverId: "kernel", accountId: null }],
    active: { providerInstanceId: "managed_instance", accessSourceId: SOURCE, modelId: MODEL },
    accessSources: [{ id: SOURCE, state: "ready", checkedAt: new Date().toISOString(), staleAfter: new Date(Date.now() + 60_000).toISOString(), eligibleModelIds: [MODEL] }],
    models: [{ id: MODEL, status: "current", eligibleAccessSourceIds: [SOURCE] }],
  } as unknown as AiProviderSnapshotV3;
}
const options = () => ({
  homePath: home, ownerIds: ["owner"], providerSnapshotReader: { getSnapshot: async () => canonical() },
  fundedCredentialProvider: { enabled: true, getCredential: async () => ({ token: "synthetic", relayBaseUrl: "https://relay.invalid" }) } as never,
  fetchImpl: fetchImpl as never,
});
const brain = () => { const appAi = createAppAiRouteRuntime(options()); return createKernelBrainAnswer({ appAi: () => appAi }); };
/** The app bridge: what an installed app with this slug gets. */
const bridge = () => createRuntimeAppAiRoutes(options());
const appGenerate = (app: string) => bridge().request("/", { method: "POST", body: JSON.stringify({ app, prompt: "notes" }) });
const policy = (value: unknown) => writeFile(join(home, "system/app-ai.json"), JSON.stringify(value));
const signal = () => AbortSignal.timeout(5_000);

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "brain-builtin-grant-"));
  await mkdir(join(home, "system"));
  vi.clearAllMocks();
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

it.each([
  ["no policy file exists", undefined],
  ["the policy names only installed apps", { apps: ["notes"] }],
  ["the policy turns Brain on explicitly", { apps: [], builtIn: { brain: true } }],
])("Brain Ask uses the owner's selected route when %s, and an installed app named brain gets nothing", async (_name, value) => {
  if (value) await policy(value);
  const ask = brain();
  const route = await ask.describe(signal());
  expect(route).toMatchObject({ available: true, label: `Matrix AI · ${MODEL}` });
  expect(await ask.complete("prompt with snippets", signal(), route)).toBe("result");
  expect(fetchImpl).toHaveBeenCalledOnce();

  expect(await isAppAiAllowed(home, "brain")).toBe(false);
  expect((await bridge().request("/routes?app=brain")).status).toBe(403);
  expect((await appGenerate("brain")).status).toBe(403);
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it("the owner turns Brain Ask off with builtIn.brain false, and an app grant named brain does not turn it back on", async () => {
  await policy({ apps: ["brain"], builtIn: { brain: false } });
  const ask = brain();
  const route = await ask.describe(signal());
  expect(route).toMatchObject({ available: false });
  await expect(ask.complete("prompt with snippets", signal(), { available: true, label: "x", allowsGoogleData: false, routeId: JSON.stringify(Object.values(ROUTE)) })).rejects.toThrow("BrainAskRouteUnavailable");
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("an installed app the owner granted under the slug brain keeps its own access while Brain Ask is off", async () => {
  await policy({ apps: ["brain"], builtIn: { brain: false } });
  expect(await isAppAiAllowed(home, "brain")).toBe(true);
  const response = await appGenerate("brain");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ text: "result" });
});

it("sends nothing when the owner turns Brain Ask off between showing the route and completing", async () => {
  const ask = brain();
  const route = await ask.describe(signal());
  expect(route.available).toBe(true);
  await policy({ apps: [], builtIn: { brain: false } });
  await expect(ask.complete("prompt with snippets", signal(), route)).rejects.toThrow("BrainAskRouteUnavailable");
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("the app bridge cannot present the built-in identity", async () => {
  // Brain is on by default here; no spelling of an app identity reaches that grant.
  for (const app of ["brain", "builtIn.brain", "builtIn:brain", "builtin/brain", "builtIn/brain"]) {
    const response = await appGenerate(app);
    expect([400, 403]).toContain(response.status);
    expect(await isAppAiAllowed(home, app).catch(() => false)).toBe(false);
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("the in-process runtime serves only known built-ins, never an app slug", async () => {
  await policy({ apps: ["notes"] });
  const appAi = createAppAiRouteRuntime(options());
  await expect(appAi.resolveRoute("notes" as never, signal())).rejects.toThrow();
  await expect(appAi.generateOnRoute({ builtIn: "notes" as never, routeId: JSON.stringify(Object.values(ROUTE)), prompt: "notes" }, signal())).rejects.toThrow();
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("fails closed for Brain and for apps when the built-in section is not the documented shape", async () => {
  await policy({ apps: ["notes"], builtIn: { brain: "yes" } });
  expect(await brain().describe(signal())).toMatchObject({ available: false });
  await expect(isAppAiAllowed(home, "notes")).rejects.toThrow();
  await policy({ apps: ["notes"], builtIn: { other: true } });
  expect(await brain().describe(signal())).toMatchObject({ available: false });
});
