import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, expect, it, vi } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { TOKEN_SCOPE_BUNDLES, type ApiAccessClaims } from "@matrix-os/contracts/public-api";
import { invalidateAppIndexCache } from "../../packages/gateway/src/app-runtime/app-index";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { decideTokenCall } from "../../packages/gateway/src/public-api/token-admission";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import * as git from "../../packages/gateway/src/views/git-fetch";

afterEach(() => {
  unbindPublicApi();
  invalidateAppIndexCache();
  vi.restoreAllMocks();
});

it("delivers Git and state changes to an SDK views.events subscriber after snapshot resync", async () => {
  const { dialect } = await KyselyPGlite.create();
  const db = new Kysely<any>({ dialect });
  const home = await mkdtemp(join(tmpdir(), "view-events-"));
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
  const api = registerPublicApi(app, {
    env: { NODE_ENV: "test", MATRIX_FLAGS: "all" }, homePath: home, terminal: null, terminalOwnerIds: [], ownerDb: () => db,
  });
  const client = createMatrixClient({
    platformUrl: "", gatewayUrl: "http://gw", localSlot: "primary", auth: { kind: "session" },
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => app.request(String(input).replace("http://gw", ""), init)) as typeof fetch,
  });
  const computer = client.computer("primary");
  const source = { git: "https://github.com/acme/demo" };
  const id = "view:demo.main";
  const secondary = "view:demo.secondary";
  let version = 1;
  vi.spyOn(git, "fetchGitViewSource").mockImplementation(async () => {
    const dir = await mkdtemp(join(home, "clone-"));
    await mkdir(join(dir, "assets"));
    await writeFile(join(dir, "matrix.json"), JSON.stringify({
      name: "Demo", slug: "demo", version: `${version}.0.0`, runtime: "static", runtimeVersion: "^1.0.0",
      contributes: { views: [
        { id: "main", title: "Main", entry: "index.html" },
        ...(version === 1 ? [{ id: "secondary", title: "Secondary", entry: "index.html" }] : []),
      ] },
    }));
    await writeFile(join(dir, "index.html"), `<!doctype html>${version}`);
    return { dir, sha: String(version).repeat(40), cleanup: () => rm(dir, { recursive: true, force: true }) };
  });

  // Force a stale-epoch reconnect, then use the real list snapshot and cursor.
  const resync = vi.fn(async () => (await computer.views.list()).cursor);
  const event = vi.fn();
  let subscription: ReturnType<typeof computer.subscribe> | undefined;
  try {
    expect((await computer.views.list()).items.map((view) => view.id)).not.toContain(id);
    subscription = computer.subscribe("views.events", { after: "old.0", onEvent: event, resync });
    await vi.waitFor(() => expect(resync).toHaveBeenCalledOnce());
    const history: string[] = [];
    function assertEvents(...views: string[]) {
      history.push(...views);
      return vi.waitFor(() => expect(event.mock.calls.map(([payload]) => payload)).toEqual(
        history.map((view, index) => ({ view, revision: index + 1 })),
      ));
    }

    const install = async () => {
      const preview = await computer.views.install.preview({ source });
      await computer.views.install.commit({ previewId: preview.previewId, scopes: [] });
    };
    await install();
    await assertEvents(id, secondary);
    expect((await computer.views.list()).items.map((view) => view.id)).toContain(id);

    version = 2;
    await install();
    await assertEvents(id, secondary);
    const updated = (await computer.views.list()).items;
    expect(updated.find((view) => view.id === id)?.version).toBe("2.0.0");
    expect(updated.map((view) => view.id)).not.toContain(secondary);

    const removed = await computer.views.uninstall({ view: id });
    await assertEvents(id);
    expect((await computer.views.list()).items.map((view) => view.id)).not.toContain(id);

    await computer.views.restore({ token: removed.undo.token });
    await assertEvents(id);
    await computer.views.disable({ view: id });
    await assertEvents(id);
    expect((await computer.views.list()).items.find((view) => view.id === id)?.state).toBe("disabled");

    await computer.views.enable({ view: id });
    await assertEvents(id);
    expect((await computer.views.list()).items.find((view) => view.id === id)?.state).toBe("ready");

    for (let crash = 0; crash < 3; crash++) await computer.views.crash.report({ view: id });
    await assertEvents(id);
    const crashed = await computer.views.list();
    expect(crashed.items.find((view) => view.id === id)?.state).toBe("crashed");
    expect(crashed.cursor).toBe(subscription.cursor());
  } finally {
    subscription?.close();
    await api.close();
    await db.destroy();
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);

it("does not grant views.events to Admin tokens", () => {
  const claims = { tid: "tok_aaaaaaaaaaaaaaaaaaaa", cmp: null, scp: TOKEN_SCOPE_BUNDLES.admin.scopes } as unknown as ApiAccessClaims;
  expect(decideTokenCall({ claims, operation: "views.events", scope: "views.state", runtimeSlot: "primary" }))
    .toEqual({ allowed: false, reason: "not_bound" });
});
