// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import { OsViewStateWithExtrasResponseSchema } from "@matrix-os/contracts";
import { OsViewStateRepository } from "../../packages/gateway/src/os-view-state/repository.js";
import { createOsViewStateRoutes } from "../../packages/gateway/src/os-view-state/routes.js";
import {
  createDesktopExtrasClient,
  createFetchDesktopExtrasTransport,
  useDesktopExtras,
  type DesktopExtrasClient,
} from "../../packages/ui/src/desktop";

/**
 * Codex r3 P0: the Desktop extras hook kept the old computer's confirmed state and queued
 * edits when its client changed, so an edit built from computer A's folders could be accepted
 * by computer B (same revision) and replace B's folders.
 */
const hex = (seed: number) => seed.toString(16).padStart(32, "0");

async function computer(folderName: string, seed: number) {
  const pglite = await KyselyPGlite.create();
  const repository = new OsViewStateRepository(pglite.dialect);
  await repository.bootstrap();
  const app = new Hono();
  app.route("/api/os-view-state", createOsViewStateRoutes({ repository, getOwnerId: () => "owner-1", desktopExtrasEnabled: () => true }));
  const client = createDesktopExtrasClient(createFetchDesktopExtrasTransport("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    return app.request(`${url.pathname}${url.search}`, init);
  }) as typeof fetch));
  const loaded = await client.load();
  await client.update(loaded!, () => ({ desktopExtras: { folders: [{ folderId: `osvf_${hex(seed)}`, name: folderName, items: [], x: 20, y: 20 }] } }));
  const saved = async () => OsViewStateWithExtrasResponseSchema.parse(await (await app.request("/api/os-view-state?include=desktopExtras")).json());
  return { client, saved, destroy: () => repository.destroy() };
}

describe("Desktop extras across a computer switch", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    cleanup();
    for (const destroy of cleanups.splice(0)) await destroy();
  });

  it("never writes one computer's folders onto another", async () => {
    const a = await computer("A folder", 1);
    const b = await computer("B folder", 2);
    cleanups.push(a.destroy, b.destroy);
    expect((await a.saved()).revision).toBe((await b.saved()).revision);

    const hook = renderHook(({ client }: { client: DesktopExtrasClient }) => useDesktopExtras(client, 0), { initialProps: { client: a.client } });
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    expect(hook.result.current.state?.desktopExtras.folders.map((entry) => entry.name)).toEqual(["A folder"]);

    // Switch to B and edit at once, before B's own state has loaded.
    let wrote: Promise<boolean> = Promise.resolve(false);
    act(() => {
      hook.rerender({ client: b.client });
      wrote = hook.result.current.update((latest) => ({
        desktopExtras: { folders: [...latest.desktopExtras.folders, { folderId: `osvf_${hex(3)}`, name: "New", items: [], x: 120, y: 20 }] },
      }));
    });
    await act(async () => { await wrote; });
    await waitFor(() => expect(hook.result.current.state?.desktopExtras.folders.map((entry) => entry.name)).toContain("B folder"));
    expect(hook.result.current.state?.desktopExtras.folders.map((entry) => entry.name)).not.toContain("A folder");
    const names = (await b.saved()).desktopExtras.folders.map((entry) => entry.name);
    expect(names).toContain("B folder");
    expect(names).not.toContain("A folder");
  });
});
