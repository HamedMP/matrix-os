import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { appAiRouteId, createAppAiRouteRuntime } from "../../packages/gateway/src/app-ai/runtime.js";

// In-process app AI for gateway features (Brain Ask). A caller shows its owner the resolved route and
// then generates on that id; a fault here would let a prompt reach a route the owner was not shown.

const SOURCE = "matrix_cloudflare";
const A = "@cf/test/model-a";
const B = "@cf/test/model-b";
const selection = (modelId: string) => ({ harnessId: "matrix_ai", accountId: null, accessSourceId: SOURCE, modelId });
let home: string;
let active: string | null;
const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
  Response.json({ choices: [{ finish_reason: "stop", message: { content: "result" } }] }));

function canonical(): AiProviderSnapshotV3 {
  return {
    instances: [{ id: "managed_instance", driverId: "kernel", accountId: null }],
    active: active ? { providerInstanceId: "managed_instance", accessSourceId: SOURCE, modelId: active } : {},
    accessSources: [{ id: SOURCE, state: "ready", checkedAt: new Date().toISOString(), staleAfter: new Date(Date.now() + 60_000).toISOString(), eligibleModelIds: [A, B] }],
    models: [A, B].map((id) => ({ id, status: "current", eligibleAccessSourceIds: [SOURCE] })),
  } as unknown as AiProviderSnapshotV3;
}
const runtime = (lifecycle?: Parameters<typeof createAppAiRouteRuntime>[0]["lifecycle"]) => createAppAiRouteRuntime({
  homePath: home, ownerIds: ["owner"], lifecycle, providerSnapshotReader: { getSnapshot: async () => canonical() },
  fundedCredentialProvider: { enabled: true, getCredential: async () => ({ token: "synthetic", relayBaseUrl: "https://relay.invalid" }) } as never,
  fetchImpl: fetchImpl as never,
});
const grant = (policy: unknown) => writeFile(join(home, "system/app-ai.json"), JSON.stringify(policy));
const signal = () => AbortSignal.timeout(5_000);
const sentModel = () => (JSON.parse(fetchImpl.mock.calls[0]![1]!.body as string) as { model: string }).model;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "app-ai-route-runtime-"));
  await mkdir(join(home, "system"));
  active = A;
  vi.clearAllMocks();
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

it("resolves the built-in's selected route with a stable id and label", async () => {
  await grant({ apps: [] });
  expect(await runtime().resolveRoute("brain", signal())).toEqual({
    id: appAiRouteId(selection(A)), label: `Matrix AI · ${A}`, selection: selection(A),
  });
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("resolves no route when the owner turned the built-in off, for a legacy fixed-model policy, or without a selection", async () => {
  await grant({ apps: ["brain"], builtIn: { brain: false } });
  expect(await runtime().resolveRoute("brain", signal())).toBeNull();
  await grant({ apps: ["brain"], model: "claude-sonnet-5" });
  expect(await runtime().resolveRoute("brain", signal())).toBeNull();
  await grant({ apps: [] });
  active = null;
  expect(await runtime().resolveRoute("brain", signal())).toBeNull();
});

it("generates on exactly the resolved route", async () => {
  await grant({ apps: [] });
  const api = runtime();
  const route = (await api.resolveRoute("brain", signal()))!;
  expect(await api.generateOnRoute({ builtIn: "brain", routeId: route.id, prompt: "notes" }, signal())).toEqual({ text: "result" });
  expect(sentModel()).toBe(A);
});

it("sends nothing when the selection, the fixed policy route or the grant changed after resolving", async () => {
  await grant({ apps: [] });
  const api = runtime();
  const route = (await api.resolveRoute("brain", signal()))!;
  active = B;
  await expect(api.generateOnRoute({ builtIn: "brain", routeId: route.id, prompt: "notes" }, signal())).rejects.toThrow();
  active = A;
  await grant({ apps: ["brain"], route: selection(B) });
  await expect(api.generateOnRoute({ builtIn: "brain", routeId: route.id, prompt: "notes" }, signal())).rejects.toThrow();
  await grant({ apps: ["brain"], builtIn: { brain: false } });
  await expect(api.generateOnRoute({ builtIn: "brain", routeId: route.id, prompt: "notes" }, signal())).rejects.toThrow();
  await grant({ apps: ["brain"], model: "claude-sonnet-5" });
  await expect(api.generateOnRoute({ builtIn: "brain", routeId: route.id, prompt: "notes" }, signal())).rejects.toThrow();
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("refuses work once the shared app-AI lifetime is shutting down", async () => {
  await grant({ apps: [] });
  const shutdown = new AbortController();
  const api = runtime({ signal: shutdown.signal, track: (operation) => operation() });
  const route = (await api.resolveRoute("brain", signal()))!;
  shutdown.abort();
  await expect(api.generateOnRoute({ builtIn: "brain", routeId: route.id, prompt: "notes" }, signal())).rejects.toThrow();
  expect(fetchImpl).not.toHaveBeenCalled();
});
