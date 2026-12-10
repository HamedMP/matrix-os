import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppCapabilityRoutes } from "../../../packages/gateway/src/app-capabilities/routes.js";
import { invalidateAppIndexCache } from "../../../packages/gateway/src/app-runtime/app-index.js";
import { createBotIntegrationClient, createPlatformIntegrationTransport } from "../../../packages/gateway/src/bots/integration-client.js";
import { registerAppRuntimeRoutes } from "../../../packages/gateway/src/server/app-runtime-routes.js";

/**
 * Outcome: an app whose install or update is not settled (its checkpoint is still on the
 * computer: the owner database has not said whether its tables committed, or a rollback has not
 * finished) does not run and reaches no connected service until it is. A release that may still
 * be taken back never runs against the previous schema or acts on the owner's accounts.
 * Fault (ENG-764 Codex r10 P1-1): My apps marked the release pending, and the runtime opened it
 * and authorized its capability calls all the same.
 */
const KEY = "publication-settlement-test-32-by";
const CHECKPOINT = JSON.stringify({
  slug: "garden", listingId: "abc123:garden", startedAt: "2026-12-08T00:00:00.000Z", replacing: true, previousGrant: null, previousRecord: null, trash: null,
  commit: { token: "11111111-2222-4333-8444-555555555555", versionId: "22222222-2222-4333-8444-555555555555" },
});

let root: string, homePath: string;
const managers: Array<ReturnType<typeof registerAppRuntimeRoutes>> = [];
const transport = vi.fn(async (_owner: string, request: { path: string }) => {
  if (request.path === "/") return Response.json([{ id: "conn", service: "google_calendar", account_label: "Home", status: "active" }]);
  if (request.path === "/agent-catalog") return Response.json([{ id: "google_calendar", actions: { list_events: { description: "List events", risk: "read", params: {} } } }]);
  return Response.json({ data: { events: [] } });
});

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-settlement-"));
  homePath = join(root, "home");
  await mkdir(join(homePath, "apps/garden"), { recursive: true });
  await mkdir(join(homePath, "system"), { recursive: true });
  await mkdir(join(homePath, "data/store-staging/checkpoints"), { recursive: true });
  await writeFile(join(homePath, "apps/garden/matrix.json"), JSON.stringify({ name: "Garden", slug: "garden", runtime: "static", version: "1.1.0", runtimeVersion: "^1.0.0", scope: "personal", listingTrust: "first_party" }));
  await writeFile(join(homePath, "apps/garden/index.html"), "<!doctype html><title>Garden 1.1.0</title>");
  await writeFile(join(homePath, "system/app-capabilities.json"), JSON.stringify({ apps: { garden: { services: { google_calendar: ["list_events"] } } } }));
  invalidateAppIndexCache();
  // Back to the transport above: a test may replace it.
  transport.mockReset();
});
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdownAll();
  await rm(root, { recursive: true, force: true });
});

const checkpointPath = () => join(homePath, "data/store-staging/checkpoints/garden.json");
const pending = () => writeFile(checkpointPath(), CHECKPOINT);
const settled = () => rm(checkpointPath(), { force: true });

function runtime(): Hono {
  const app = new Hono();
  managers.push(registerAppRuntimeRoutes(app, { homePath, appSessionMasterSecret: KEY, devAppAuthBypass: false, publicHost: "app.matrix-os.com", onAppError: () => undefined }));
  return app;
}
function capability(input: unknown): Promise<Response> {
  const host = new Hono();
  host.route("/", createAppCapabilityRoutes({ homePath, ownerIds: ["owner"], resolveOwner: () => "owner", integrations: createBotIntegrationClient(transport as never), aiAllowed: async () => true }));
  return host.request("/", { method: "POST", body: JSON.stringify({ app: "garden", input }) });
}
const CALL = { kind: "integrations.call", service: "google_calendar", action: "list_events", params: {} };

describe("an app whose publication is not settled", () => {
  it("is not opened: no session, no launch token and no document until it is settled", async () => {
    const app = runtime();
    await pending();

    const session = await app.request("/api/apps/garden/session", { method: "POST", body: "{}" });
    expect({ status: session.status, body: await session.json(), cookie: session.headers.get("set-cookie") }).toEqual({ status: 409, body: { error: "publication_pending" }, cookie: null });
    const token = await app.request("/api/apps/garden/session-token", { method: "POST", body: "{}" });
    expect({ status: token.status, body: await token.json() }).toEqual({ status: 409, body: { error: "publication_pending" } });
    expect(await (await app.request("/api/apps/garden/manifest")).json()).toMatchObject({ publicationPending: true });

    // Settled (kept or taken back): what is on the computer opens as before.
    await settled();
    const opened = await app.request("/api/apps/garden/session", { method: "POST", body: "{}" });
    expect(opened.status).toBe(200);
    expect(await (await app.request("/api/apps/garden/manifest")).json()).not.toHaveProperty("publicationPending");
    const cookie = opened.headers.get("set-cookie")!.split(";")[0]!;
    const page = await app.request("/apps/garden/", { headers: { cookie } });
    expect({ status: page.status, text: await page.text() }).toEqual({ status: 200, text: "<!doctype html><title>Garden 1.1.0</title>" });

    // A window that was open when an update began holds a session: its documents stop as well.
    await pending();
    const refused = await app.request("/apps/garden/", { headers: { cookie } });
    expect(refused.status).toBe(409);
    expect(await refused.text()).not.toContain("Garden 1.1.0");
    expect(refused.headers.get("cache-control")).toBe("no-store");
  });

  // Outcome: a window opened in the middle of an update is told the app is still being updated
  // (and tries again), not that the app is gone. Fault (Codex r11, round-10 P1-1 partial): both
  // session routes looked the manifest up first, and an update has the previous app in Trash
  // before the new one is published, so they answered 404 while the checkpoint was there.
  it("says so while an update has the app's folder out of place, instead of not found", async () => {
    const app = runtime();
    await pending();
    await rm(join(homePath, "apps/garden"), { recursive: true });
    invalidateAppIndexCache();

    for (const route of ["session", "session-token"]) {
      const response = await app.request(`/api/apps/garden/${route}`, { method: "POST", body: "{}" });
      expect({ route, status: response.status, body: await response.json() }).toEqual({ route, status: 409, body: { error: "publication_pending" } });
    }

    // Taken back with nothing to put back: only then is the app not found.
    await settled();
    expect((await app.request("/api/apps/garden/session", { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("reaches no connected service: every capability request is refused before the provider is asked", async () => {
    await pending();
    for (const input of [{ kind: "capabilities" }, { kind: "integrations.list" }, { kind: "integrations.describe", service: "google_calendar" }, CALL]) {
      const response = await capability(input);
      expect({ status: response.status, body: await response.json() }).toEqual({ status: 409, body: { error: "This app is still being installed or updated", code: "publication_pending" } });
    }
    expect(transport).not.toHaveBeenCalled();

    await settled();
    expect((await capability(CALL)).status).toBe(200);
    expect(transport).toHaveBeenCalled();
  });

  // Outcome: an action an open app started before an update began does not reach the owner's
  // account once the update's checkpoint exists. Fault (Codex r11 P1-2): the check right before
  // the dispatch re-read the grant alone, so an action waiting on the account lookup went through.
  it("stops an action that was already under way when the update began", async () => {
    transport.mockImplementation(async (_owner: string, request: { path: string }) => {
      if (request.path === "/agent-catalog") return Response.json([{ id: "google_calendar", actions: { list_events: { description: "List events", risk: "read", params: {} } } }]);
      if (request.path === "/") {
        // The update writes its checkpoint while the action waits for the account lookup.
        await pending();
        return Response.json([{ id: "conn", service: "google_calendar", account_label: "Home", status: "active" }]);
      }
      return Response.json({ data: { events: [] } });
    });

    const response = await capability(CALL);

    expect({ status: response.status, body: await response.json() }).toEqual({ status: 409, body: { error: "This app is still being installed or updated", code: "publication_pending" } });
    expect(transport.mock.calls.map(([, request]) => request.path)).toEqual(["/agent-catalog", "/"]);
  });

  // Outcome: the same, for an action that had passed every check and was waiting its turn to be
  // sent: it does not reach the owner's account, and the app is told the update is going on (not
  // that the result is uncertain: nothing was sent).
  // Fault (Codex r12, round-11 P1-2 partial): the platform transport spaces requests out, so an
  // action can wait in its queue after the route's last check. An update that began during that
  // wait did not stop it.
  it("stops an action that was waiting to be sent when the update began", async () => {
    await writeFile(join(homePath, "system/app-capabilities.json"), JSON.stringify({ apps: { garden: { services: { google_calendar: ["create_event"] } } } }));
    const sent: string[] = [];
    // The real platform transport, with its queue; only the network is scripted.
    const platform = createPlatformIntegrationTransport({
      baseUrl: "http://platform.test/internal/integrations", machineToken: "machine-token",
      fetchImpl: (async (url: string) => {
        const path = new URL(url).pathname.replace("/internal/integrations", "") || "/";
        sent.push(path);
        if (path === "/agent-catalog") return Response.json([{ id: "google_calendar", actions: { create_event: { description: "Create an event", risk: "write", params: {} } } }]);
        if (path === "/") {
          // The update begins once the account lookup has answered and the route has asked its
          // last question: the action is in the transport's queue by then (requests start 600 ms apart).
          setTimeout(() => { void pending(); }, 100);
          return Response.json([{ id: "conn", service: "google_calendar", account_label: "Home", status: "active" }]);
        }
        return Response.json({ data: { created: true } });
      }) as never,
    });
    const host = new Hono();
    host.route("/", createAppCapabilityRoutes({ homePath, ownerIds: ["owner"], resolveOwner: () => "owner", integrations: createBotIntegrationClient(platform), aiAllowed: async () => true }));

    const response = await host.request("/", { method: "POST", body: JSON.stringify({ app: "garden", input: { kind: "integrations.call", service: "google_calendar", action: "create_event", params: {} } }) });

    expect({ status: response.status, body: await response.json() }).toEqual({ status: 409, body: { error: "This app is still being installed or updated", code: "publication_pending" } });
    expect(sent).toEqual(["/agent-catalog", "/"]);
  });

  it("stays closed while its checkpoint is one this build cannot read", async () => {
    await writeFile(checkpointPath(), JSON.stringify({ slug: "garden", format: 3 }));
    expect((await runtime().request("/api/apps/garden/session", { method: "POST", body: "{}" })).status).toBe(409);
    expect((await capability(CALL)).status).toBe(409);
    expect(transport).not.toHaveBeenCalled();
  });
});
