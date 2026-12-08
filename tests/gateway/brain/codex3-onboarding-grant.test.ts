import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { createAppAiRouteRuntime, isAppAiAllowed } from "../../../packages/gateway/src/app-ai/runtime.js";
import { FREE_ONBOARDING_ALLOWANCE_PORT } from "../../../packages/gateway/src/brain/ports.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { runStudioV2Modules, STUDIO_V2_MODULES, type StudioV2StartupContext } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { createBrainHarness, OWNER, testAllowance } from "./brain-test-support.js";

it("resolves Ask and Her independently through the owner's selected app-AI route", async () => {
  const h = await createBrainHarness({ watchVault: false });
  try {
    await mkdir(join(h.home, "system"), { recursive: true });
    const setPolicy = (builtIn: Record<string, boolean>) =>
      writeFile(join(h.home, "system/app-ai.json"), JSON.stringify({ apps: ["notes"], builtIn }));
    await setPolicy({ brain: false });
    const source = "matrix_cloudflare";
    const model = "@cf/test/model-a";
    const snapshot = {
      instances: [{ id: "managed_instance", driverId: "kernel", accountId: null }],
      active: { providerInstanceId: "managed_instance", accessSourceId: source, modelId: model },
      accessSources: [{ id: source, state: "ready", checkedAt: new Date().toISOString(),
        staleAfter: new Date(Date.now() + 60_000).toISOString(), eligibleModelIds: [model] }],
      models: [{ id: model, status: "current", eligibleAccessSourceIds: [source] }],
    } as unknown as AiProviderSnapshotV3;
    const fetchImpl = vi.fn(async () => Response.json({
      choices: [{ finish_reason: "stop", message: { content: '{"noted":[]}' } }],
    }));
    const appAiRoutes = createAppAiRouteRuntime({
      homePath: h.home, ownerIds: [OWNER], providerSnapshotReader: { getSnapshot: async () => snapshot },
      fundedCredentialProvider: { enabled: true, getCredential: async () => ({ token: "synthetic", relayBaseUrl: "https://relay.invalid" }) } as never,
      fetchImpl,
    });

    const app = new Hono();
    app.use("*", async (c, next) => {
      markAuthContextReady(c);
      setPlatformVerifiedPrincipal(c, OWNER);
      await next();
    });
    const reserve = vi.fn(testAllowance.reserve);
    const started = await runStudioV2Modules({ app, env: { MATRIX_FLAGS: "all" }, homePath: h.home, kysely: h.db,
      appAiRoutes, ownerIds: [OWNER] } as StudioV2StartupContext, [
      ...STUDIO_V2_MODULES.filter(({ id }) => id === "ws7-brain"),
      { id: "late-allowance", start: async ({ ports }) => {
        ports.provide(FREE_ONBOARDING_ALLOWANCE_PORT, { reserve, release: testAllowance.release });
      } },
    ], { log: vi.fn() });
    try {
      const session = (await (await app.request("/api/brain/onboarding/start", { method: "POST" })).json()).session;
      expect(session.notedBy).toMatchObject({ kind: "model" });
      const answer = (baseRevision: number) => app.request("/api/brain/onboarding/answers", { method: "POST", body: JSON.stringify({
        sessionId: session.id, baseRevision, text: "I live in Porto.",
      }) });
      const first = (await (await answer(session.revision)).json()).session;
      expect(first.notedBy).toMatchObject({ kind: "model" });
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(reserve).toHaveBeenCalledExactlyOnceWith(OWNER, `${session.id}:${session.revision}`);
      expect(await appAiRoutes.resolveRoute("brain", AbortSignal.timeout(1000))).toBeNull();

      await setPolicy({ "brain-onboarding": false });
      expect(await appAiRoutes.resolveRoute("brain", AbortSignal.timeout(1000))).toMatchObject({ label: `Matrix AI · ${model}` });
      expect((await (await answer(first.revision)).json()).session.notedBy).toMatchObject({ kind: "local_rules" });
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(reserve).toHaveBeenCalledOnce();
      expect(await isAppAiAllowed(h.home, "notes")).toBe(true);
    } finally {
      await started.close();
    }
  } finally {
    await h.close();
  }
});
