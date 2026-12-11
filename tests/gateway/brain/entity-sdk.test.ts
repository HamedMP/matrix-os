import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMatrixClient, type MatrixClient } from "@matrix-os/client";
import { APP_OS_SCOPES } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS } from "@matrix-os/contracts/public-api";
import { Hono } from "hono";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createDesktopBrainClient } from "../../../desktop/src/renderer/src/features/brain/desktop-brain-client.js";
import { createApiClient } from "../../../desktop/src/renderer/src/lib/api.js";
import { createShellBrainClient } from "../../../shell/src/components/brain/shell-brain-client.js";
import { createAppOsDispatch } from "../../../packages/gateway/src/app-os/dispatch.js";
import { createAppOsOwnerResolver } from "../../../packages/gateway/src/app-os/owner.js";
import { BrainEntityRepository } from "../../../packages/gateway/src/brain/entities/repository.js";
import { ExternalActionLog } from "../../../packages/gateway/src/public-api/external-action-log.js";
import { createGatewayHostFeatureGate } from "../../../packages/gateway/src/public-api/feature-gate.js";
import { createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { createPublicApiRoutes } from "../../../packages/gateway/src/public-api/routes.js";
import { API_TOKEN_CLAIMS_CONTEXT_KEY } from "../../../packages/gateway/src/public-api/token-auth.js";
import { markAuthContextReady, markDelegatedRunPrincipal, requireRequestPrincipal, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { runStudioV2Modules, STUDIO_V2_MODULES, type StudioV2StartupContext } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { createBrainDb, OWNER } from "./brain-test-support.js";

const OTHER = "unrelated_fixture_owner";
const app = new Hono();
const env = { NODE_ENV: "test", MATRIX_USER_ID: OWNER, MATRIX_FLAGS: "all" };
const resources: Array<() => Promise<unknown>> = [];
let client: MatrixClient;
let repository: BrainEntityRepository;
const post = (operation: string, input: unknown, headers: HeadersInit = {}) => {
  const requestHeaders = new Headers(headers);
  requestHeaders.set("content-type", "application/json");
  return app.request(`/api/v1/${operation}`, { method: "POST", headers: requestHeaders, body: JSON.stringify(input) });
};

beforeAll(async () => {
  const database = await createBrainDb();
  resources.unshift(database.destroy);
  const homePath = await mkdtemp(join(tmpdir(), "brain-entity-sdk-"));
  resources.unshift(() => rm(homePath, { recursive: true, force: true }));
  app.use("*", async (context, next) => {
    markAuthContextReady(context);
    setPlatformVerifiedPrincipal(context, context.req.header("x-fixture-owner") ?? OWNER);
    if (context.req.header("x-fixture-delegated")) markDelegatedRunPrincipal(context);
    if (context.req.header("x-fixture-token")) context.set(API_TOKEN_CLAIMS_CONTEXT_KEY as never, {
      sub: OWNER, tid: "tok_aaaaaaaaaaaaaaaaaaaa", tname: "fixture", scp: ["brain.entities.read", "brain.entities.write"], cmp: ["build"],
    } as never);
    await next();
  });
  const gate = createGatewayHostFeatureGate(env);
  const audit = new ExternalActionLog(database.db);
  await audit.bootstrap();
  const dispatch = createAppOsDispatch({ terminal: null, terminalOwnerIds: [], operationHandler: createOperationHandlerLookup(gate) });
  const api = createPublicApiRoutes({ dispatch, resolveOwner: createAppOsOwnerResolver(env), gate, ownerIds: [OWNER], runtimeSlot: "build", auditLog: async () => audit });
  resources.unshift(() => api.closeStreams());
  app.route("/api/v1", api.routes);
  const startup = await runStudioV2Modules({ app, env, homePath, ownerIds: [OWNER], kysely: database.db, requirePrincipal: requireRequestPrincipal } as Partial<StudioV2StartupContext> as StudioV2StartupContext, STUDIO_V2_MODULES.filter(({ id }) => id === "ws7-brain"), { log: () => undefined });
  resources.unshift(() => startup.close());
  expect(startup.started).toEqual(["ws7-brain"]);
  repository = new BrainEntityRepository(database.db, null);
  const seed = async (owner: string, name: string) => repository.upsertCandidates(owner, [{
    key: "fixture-person", kind: "person", data: { name, email: null, relation: null, sentCount: 0 }, evidence: [],
  }]);
  await seed(OWNER, "Own fixture candidate");
  await seed(OTHER, "Other fixture candidate");
  client = createMatrixClient({
    platformUrl: "https://matrix.fixture", gatewayUrl: "https://matrix.fixture/vm/owner?runtime=build", localSlot: "build", auth: { kind: "session" },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      expect(url.pathname.startsWith("/vm/owner/api/v1/")).toBe(true);
      expect(url.searchParams.get("runtime")).toBe("build");
      return app.request(url.pathname.slice("/vm/owner".length), init);
    },
  });
  resources.unshift(async () => client.dispose());
});

afterAll(async () => { for (const close of resources) await close(); });

it("lists and dismisses candidates through the selected computer with the same revision and owner guards", async () => {
  const selected = client.computer("build");
  const list = await selected.brain.entities.list({ status: "candidate" });
  expect(list).toMatchObject({ state: "ready", entities: [{ data: { name: "Own fixture candidate" }, revision: 1 }] });
  if (list.state !== "ready") throw new Error("Expected available Brain");
  const candidate = list.entities[0]!;
  const foreign = (await repository.list(OTHER, { status: "candidate" }))[0]!;
  await expect(selected.brain.entities.dismiss({ id: foreign.id, baseRevision: foreign.revision })).rejects.toMatchObject({ code: "not_found" });
  expect(await selected.brain.entities.dismiss({ id: candidate.id, baseRevision: candidate.revision })).toMatchObject({ entity: { status: "dismissed", revision: 2 } });
  await expect(selected.brain.entities.dismiss({ id: candidate.id, baseRevision: candidate.revision })).rejects.toMatchObject({ code: "conflict" });
  expect((await repository.list(OTHER, { status: "candidate" }))[0]).toEqual(foreign);
});

it("reports deliberate Brain flag disablement separately and refuses writes while disabled", async () => {
  const selected = client.computer("build");
  const [candidate] = await repository.list(OWNER);
  for (const flag of ["studio_v2_brain", "brain_personal_apps"]) {
    env.MATRIX_FLAGS = `all,-${flag}`;
    try {
      expect(await selected.brain.entities.list({ status: "candidate" })).toEqual({ state: "disabled" });
      await expect(selected.brain.entities.dismiss({ id: candidate!.id, baseRevision: candidate!.revision })).rejects.toMatchObject({ code: "unavailable" });
    } finally { env.MATRIX_FLAGS = "all"; }
  }
});

it("keeps entity operations human-only and rejects spoofed owner input", async () => {
  for (const [operation, scope] of [["brain.entities.list", "brain.entities.read"], ["brain.entities.dismiss", "brain.entities.write"]] as const) {
    expect(PUBLIC_API_BINDINGS[operation].grantableTo).toEqual([]);
    expect(APP_OS_SCOPES[scope].humanOnly).toBe(true);
  }
  expect((await post("brain.entities.list", { status: "candidate", ownerId: OWNER })).status).toBe(400);
  expect((await post("brain.entities.list", {}, { "x-fixture-owner": OTHER })).status).toBe(403);
  expect((await post("brain.entities.list", {}, { "x-fixture-delegated": "1" })).status).toBe(403);
  expect((await post("brain.entities.list", {}, { "x-fixture-token": "1" })).status).toBe(403);
});

it("keeps Her's Web and Electron entity reads and revisioned dismissals on the selected gateway", async () => {
  const paths: string[] = [];
  await repository.upsertCandidates(OWNER, [{ key: "host-review", kind: "person", data: { name: "Host fixture candidate", email: null, relation: null, sentCount: 0 }, evidence: [] }]);
  const send = async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    paths.push(url.pathname + url.search);
    return app.request(url.pathname.replace("/vm/owner/~runtime/build", ""), init);
  };
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("window", { location: new URL("https://matrix.fixture/vm/owner?runtime=build") });
  try {
    const web = createShellBrainClient().onboarding!;
    const api = createApiClient({ baseUrl: "https://matrix.fixture", getRuntimeSlot: () => "primary", fetchFn: send });
    const electron = createDesktopBrainClient(api.forRuntime("build")).onboarding!;
    const candidate = (await web.learnedEntities()).find((row) => row.kind === "person" && row.data.name === "Host fixture candidate");
    expect(candidate).toBeDefined();
    expect(await electron.learnedEntities()).toContainEqual(candidate);
    await electron.dismissEntity(candidate!.id, candidate!.revision);
    await expect(web.dismissEntity(candidate!.id, candidate!.revision)).rejects.toMatchObject({ code: "conflict" });
    expect(paths).toEqual([
      "/vm/owner/~runtime/build/api/v1/brain.entities.list",
      "/api/v1/brain.entities.list?runtime=build",
      "/api/v1/brain.entities.dismiss?runtime=build",
      "/vm/owner/~runtime/build/api/v1/brain.entities.dismiss",
    ]);
  } finally { vi.unstubAllGlobals(); }
});
