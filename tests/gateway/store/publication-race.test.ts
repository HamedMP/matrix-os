import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateManifestCache } from "../../../packages/gateway/src/app-runtime/manifest-loader.js";
import { registerAppRuntimeRoutes } from "../../../packages/gateway/src/server/app-runtime-routes.js";
import { removeInstallCheckpoint, writeInstallCheckpoint } from "../../../packages/gateway/src/store/staging.js";

/**
 * Outcome: a request for an app that was already on its way when an update of that app began
 * never gets the new release while that release may still be taken back.
 *
 * The two hooks below stop a request at the two places it waits on the filesystem (the manifest
 * lookup, and right after the document was opened), so the update's own steps can run there. The
 * update itself uses the Store's checkpoint functions and real folder moves.
 */
const hooks: { beforeManifest?: () => Promise<void>; afterDocument?: () => Promise<void> } = {};
vi.mock("../../../packages/gateway/src/app-runtime/manifest-loader.js", async original => {
  const real = await original<typeof import("../../../packages/gateway/src/app-runtime/manifest-loader.js")>();
  return {
    ...real,
    loadManifest: async (...args: Parameters<typeof real.loadManifest>) => {
      const hook = hooks.beforeManifest;
      hooks.beforeManifest = undefined;
      await hook?.();
      return real.loadManifest(...args);
    },
  };
});
vi.mock("../../../packages/gateway/src/app-runtime/serve-static.js", async original => {
  const real = await original<typeof import("../../../packages/gateway/src/app-runtime/serve-static.js")>();
  return {
    ...real,
    serveStaticFileWithin: async (...args: Parameters<typeof real.serveStaticFileWithin>) => {
      const response = await real.serveStaticFileWithin(...args);
      const hook = hooks.afterDocument;
      hooks.afterDocument = undefined;
      await hook?.();
      return response;
    },
  };
});

const KEY = "publication-race-test-32-bytes-ok";
const V1_PAGE = "<!doctype html><title>Garden 1.0.0</title>";
const V2_PAGE = "<!doctype html><title>Garden 1.1.0</title>";
const manifest = (version: string) => JSON.stringify({ name: "Garden", slug: "garden", runtime: "static", version, runtimeVersion: "^1.0.0", scope: "personal", listingTrust: "first_party" });

let root: string, homePath: string;
const managers: Array<ReturnType<typeof registerAppRuntimeRoutes>> = [];

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-race-"));
  homePath = join(root, "home");
  await mkdir(join(homePath, "apps/garden"), { recursive: true });
  await writeFile(join(homePath, "apps/garden/matrix.json"), manifest("1.0.0"));
  await writeFile(join(homePath, "apps/garden/index.html"), V1_PAGE);
  // The update's staged release, ready to be renamed into place.
  await mkdir(join(root, "stage"), { recursive: true });
  await writeFile(join(root, "stage/matrix.json"), manifest("1.1.0"));
  await writeFile(join(root, "stage/index.html"), V2_PAGE);
  invalidateManifestCache();
  hooks.beforeManifest = undefined;
  hooks.afterDocument = undefined;
});
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdownAll();
  await rm(root, { recursive: true, force: true });
});

function runtime(): Hono {
  const app = new Hono();
  managers.push(registerAppRuntimeRoutes(app, { homePath, appSessionMasterSecret: KEY, devAppAuthBypass: false, publicHost: "app.matrix-os.com", onAppError: () => undefined }));
  return app;
}
async function openSession(app: Hono): Promise<string> {
  const opened = await app.request("/api/apps/garden/session", { method: "POST", body: "{}" });
  expect(opened.status).toBe(200);
  return opened.headers.get("set-cookie")!.split(";")[0]!;
}
const CHECKPOINT = {
  slug: "garden", listingId: "abc123:garden", startedAt: "2026-12-08T00:00:00.000Z", replacing: true, previousGrant: null, previousRecord: null, trash: null,
  commit: { token: "11111111-2222-4333-8444-555555555555", versionId: "22222222-2222-4333-8444-555555555555" },
};
/** The update's steps up to the rename that makes the release visible; its commit is not known yet. */
async function publishUpdate(): Promise<void> {
  await writeInstallCheckpoint(homePath, CHECKPOINT);
  await rename(join(homePath, "apps/garden"), join(root, "old"));
  await rename(join(root, "stage"), join(homePath, "apps/garden"));
  invalidateManifestCache();
}
/** The update is taken back: the previous app returns and the checkpoint goes. */
async function takeUpdateBack(): Promise<void> {
  await rename(join(homePath, "apps/garden"), join(root, "stage"));
  await rename(join(root, "old"), join(homePath, "apps/garden"));
  await removeInstallCheckpoint(homePath, "garden");
  invalidateManifestCache();
}

describe.skipIf(process.platform !== "linux")("an app opened at the moment its update begins", () => {
  // Outcome: the window is told the app is still being updated (and tries again), not that the
  // app is gone. Fault (ENG-764 Codex r12, round-10 P1-1 partial): the session routes asked for
  // the checkpoint once, before the manifest lookup. An update that began during the lookup had
  // the previous app in Trash by the time the lookup looked, and the answer was 404.
  it.each(["session", "session-token"])("answers publication_pending from %s when the previous app left during the lookup", async route => {
    const app = runtime();
    hooks.beforeManifest = async () => {
      await writeInstallCheckpoint(homePath, CHECKPOINT);
      await rename(join(homePath, "apps/garden"), join(root, "old"));
      invalidateManifestCache();
    };

    const response = await app.request(`/api/apps/garden/${route}`, { method: "POST", body: "{}" });

    expect({ status: response.status, body: await response.json(), cookie: response.headers.get("set-cookie") }).toEqual({ status: 409, body: { error: "publication_pending" }, cookie: null });
  });

  it("still answers not found for an app that is not on the computer and has no checkpoint", async () => {
    await rm(join(homePath, "apps/garden"), { recursive: true });
    invalidateManifestCache();

    expect((await runtime().request("/api/apps/garden/session", { method: "POST", body: "{}" })).status).toBe(404);
  });
});

describe.skipIf(process.platform !== "linux")("a document request that an update overtakes", () => {
  // Fault (ENG-764 Codex r12 P1-2): the pending check ran once, before the request's filesystem
  // reads. An update that renamed its release into place during those reads was served, with its
  // checkpoint still on the computer.
  it("does not get the new release while its checkpoint is there", async () => {
    const app = runtime();
    const cookie = await openSession(app);
    hooks.beforeManifest = publishUpdate;

    const page = await app.request("/apps/garden/", { headers: { cookie } });

    expect({ status: page.status, newRelease: (await page.text()).includes("Garden 1.1.0"), cache: page.headers.get("cache-control") })
      .toEqual({ status: 409, newRelease: false, cache: "no-store" });
  });

  // The same request, when the update was taken back before it finished: the checkpoint is gone
  // again by the time the request could ask, and what it read was the release that was taken back.
  it("does not get a release that was published and taken back while it was read", async () => {
    const app = runtime();
    const cookie = await openSession(app);
    hooks.beforeManifest = publishUpdate;
    hooks.afterDocument = takeUpdateBack;

    const page = await app.request("/apps/garden/", { headers: { cookie } });

    expect({ status: page.status, newRelease: (await page.text()).includes("Garden 1.1.0") }).toEqual({ status: 409, newRelease: false });
    // Nothing is pending any more: the next request gets the app that is installed.
    const again = await app.request("/apps/garden/", { headers: { cookie } });
    expect({ status: again.status, text: await again.text() }).toEqual({ status: 200, text: V1_PAGE });
  });

  it("gets the document when nothing was published meanwhile", async () => {
    const app = runtime();
    const cookie = await openSession(app);

    const page = await app.request("/apps/garden/", { headers: { cookie } });

    expect({ status: page.status, text: await page.text() }).toEqual({ status: 200, text: V1_PAGE });
  });
});
