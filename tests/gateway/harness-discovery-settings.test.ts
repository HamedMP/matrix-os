import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader, ProviderSettingsSnapshotSchema } from "@matrix-os/contracts";
import { createHarnessDiscoveryRuntime } from "../../packages/gateway/src/ai-providers/harness-discovery-runtime.js";
import { createProviderSettingsRoutes } from "../../packages/gateway/src/ai-providers/provider-settings-routes.js";

const target = { ownerId: "owner", machineId: "machine_a", runtimeSlot: "primary" };
const builtins = ["hermes", "openclaw", "pi", "opencode"] as const;
const snapshot = ProviderSettingsSnapshotSchema.parse({
  contractVersion: 1, projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 0 },
  revision: 0, refreshedAt: "2026-12-10T12:00:00Z", access: { mode: "writable" },
  supportedActions: [], harnessCatalog: builtins.map(harness => ({ harness, displayName: harness,
    installState: "unknown", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" })),
  harnesses: [], accounts: [], accessSources: [], modelProviders: [], gatewayPolicy: null,
});

let db: Kysely<any>;
let home: string;
beforeEach(async () => {
  const instance = await KyselyPGlite.create();
  db = new Kysely({ dialect: instance.dialect });
  home = await mkdtemp(join(tmpdir(), "matrix-harness-path-settings-"));
  vi.stubEnv("MATRIX_MACHINE_ID", target.machineId);
  vi.stubEnv("MATRIX_RUNTIME_SLOT", target.runtimeSlot);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await db.destroy();
  await rm(home, { recursive: true, force: true });
});

function runtime(machineId = target.machineId) {
  return createHarnessDiscoveryRuntime({ db, ownerId: target.ownerId,
    scope: () => ({ ...target, machineId }), home, configHome: home, nodePrefix: join(home, "unused-runtime"), systemDirectories: [] });
}

function mount(discovery = runtime(), owner = true) {
  const app = new Hono();
  app.route("/api/ai", createProviderSettingsRoutes({
    store: { getSnapshot: async () => ({ ...snapshot }), mutate: vi.fn() },
    getPrincipal: () => ({ userId: owner ? target.ownerId : "guest" }),
    canEditHarnessPaths: () => owner, harnessDiscovery: discovery, harnessDiscoveryEnabled: async () => true,
  }));
  return app;
}

function update(app: Hono, path: string | null, baseRevision: number, machineId: string | null = target.machineId) {
  return app.request("/api/ai/provider-settings/harnesses/codex/path", {
    method: "PUT", headers: {
      "content-type": "application/json",
      ...(machineId ? { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader({ ...target, machineId }) } : {}),
    }, body: JSON.stringify({ path, baseRevision }),
  });
}

const read = async (app: Hono, includeSafety = false) => {
  const response = await app.request("/api/ai/provider-settings?includeHarnessDiscovery=true"
    + (includeSafety ? "&includeHarnessDiscoverySafety=true" : ""));
  expect(response.status).toBe(200);
  return ProviderSettingsSnapshotSchema.parse(await response.json()).harnessDiscovery;
};

it("negotiates the unsafe-location reason while keeping the legacy discovery response parseable", async () => {
  const bin = join(home, ".local", "bin");
  await mkdir(bin, { recursive: true, mode: 0o700 });
  await writeFile(join(bin, "opencode"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  await chmod(bin, 0o775);
  const app = mount();
  await vi.waitFor(async () => expect(await read(app)).toMatchObject({ state: "ready" }));
  const getOpenCode = async (includeSafety: boolean) => (await read(app, includeSafety))?.harnesses.find(row => row.id === "opencode");
  expect((await getOpenCode(false))?.binary).toEqual({ state: "not_found_on_path" });
  expect((await getOpenCode(true))?.binary).toEqual({ state: "blocked", reason: "unsafe_location" });
});

it("negotiates discovery, returns promptly while checking and persists a redacted path on its computer", async () => {
  const binary = join(home, "my private codex");
  await writeFile(binary, "#!/bin/sh\nprintf 'codex 4.2.0\\n'\n", { mode: 0o700 });
  const app = mount();
  expect(await (await app.request("/api/ai/provider-settings")).json()).not.toHaveProperty("harnessDiscovery");
  expect(await read(app)).toMatchObject({ state: "checking", canSetPath: true });
  const saved = await update(app, "~/my private codex", 0);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({ revision: 1 });
  expect((await update(app, null, 0)).status).toBe(409);
  const restarted = mount();
  await vi.waitFor(async () => {
    const discovery = await read(restarted);
    expect(discovery).toMatchObject({ state: "ready", revision: 1 });
    expect(discovery?.harnesses.find(row => row.id === "codex")).toMatchObject({ overrideSet: true,
      binary: { state: "found", version: "4.2.0", source: "override" } });
    expect(JSON.stringify(discovery)).not.toContain(binary);
  });
  const another = mount(runtime("machine_b"));
  await vi.waitFor(async () => expect(await read(another)).toMatchObject({ state: "ready", revision: 0 }));
  expect((await update(app, null, 1)).status).toBe(200);
  await vi.waitFor(async () => {
    const discovery = await read(app);
    expect(discovery).toMatchObject({ state: "ready", revision: 2 });
    expect(discovery?.harnesses.find(row => row.id === "codex")).toMatchObject({ overrideSet: false, binary: { state: "not_found_on_path" } });
  });
});

it("refuses an unsafe path, another computer, an absent binding and another owner", async () => {
  const discovery = runtime();
  const app = mount(discovery);
  expect((await update(app, "relative/codex", 0)).status).toBe(400);
  expect((await update(app, null, 0, "machine_b")).status).toBe(409);
  expect((await update(app, null, 0, null)).status).toBe(400);
  expect((await update(mount(discovery, false), null, 0)).status).toBe(403);
  await vi.waitFor(async () => expect(await read(app)).toMatchObject({ state: "ready", revision: 0 }));
});
