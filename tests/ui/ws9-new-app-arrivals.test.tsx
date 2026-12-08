// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import { OsViewStateRepository } from "../../packages/gateway/src/os-view-state/repository.js";
import { createOsViewStateRoutes } from "../../packages/gateway/src/os-view-state/routes.js";
import { createNewAppPlacer } from "../../packages/gateway/src/apps-created/placement.js";
import {
  NewAppBadge,
  NewAppToast,
  createDesktopExtrasClient,
  createFetchDesktopExtrasTransport,
  useDesktopExtras,
  useNewAppArrivals,
  type DesktopExtrasClient,
} from "../../packages/ui/src/desktop";

const APP_PATH = "apps/demo/index.html";

describe("WS-9 A3 'Added to your desktop' with Undo", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: OsViewStateRepository;
  let client: DesktopExtrasClient;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new OsViewStateRepository(pglite.dialect);
    await repository.bootstrap();
    const app = new Hono();
    app.route("/api/os-view-state", createOsViewStateRoutes({ repository, getOwnerId: () => "owner-1", desktopExtrasEnabled: () => true }));
    client = createDesktopExtrasClient(createFetchDesktopExtrasTransport("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      return app.request(`${url.pathname}${url.search}`, init);
    }) as typeof fetch));
    const placed = await createNewAppPlacer({
      repository,
      ownerId: "owner-1",
      listCatalog: async () => [{ name: "Demo", slug: "demo", file: "demo/index.html", path: `/files/${APP_PATH}` } as never],
    }).placeNew("demo");
    expect(placed).toBe("added");
  });

  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await repository.destroy();
  });

  function Harness({ using = client }: { using?: DesktopExtrasClient }) {
    const extras = useDesktopExtras(using, 0);
    const arrivals = useNewAppArrivals(extras);
    const icons = extras.state?.document.desktop.icons ?? [];
    return (
      <div>
        {icons.map((icon) => (
          <button key={icon.path} type="button" data-icon={icon.path} onDoubleClick={() => arrivals.markOpened(icon.path)}>
            {icon.path}{arrivals.hasBadge(icon.path) ? <NewAppBadge /> : null}
          </button>
        ))}
        <NewAppToast arrival={arrivals.arrival} onUndo={arrivals.undo} onDismiss={arrivals.dismiss} />
      </div>
    );
  }

  async function saved() {
    return repository.getOrCreateWithExtras("owner-1");
  }

  it("announces the new app with its badge, and Undo removes only the placement", async () => {
    render(<Harness />);
    expect(await screen.findByText("Added to your desktop")).toBeTruthy();
    expect(document.querySelector(`[data-icon='${APP_PATH}'] [data-new-app-badge]`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(async () => expect((await saved()).document.desktop.icons.some((icon) => icon.path === APP_PATH)).toBe(false));
    const meta = (await saved()).desktopExtras.iconMeta[APP_PATH];
    expect(meta?.addedAt).toBeTruthy();
    expect(meta?.badge).toBeUndefined();
  });

  it("clears the badge on first open and records when it was opened", async () => {
    render(<Harness />);
    await screen.findByText("Added to your desktop");
    fireEvent.doubleClick(document.querySelector(`[data-icon='${APP_PATH}']`)!);
    await waitFor(async () => expect((await saved()).desktopExtras.iconMeta[APP_PATH]?.badge).toBeUndefined());
    expect((await saved()).desktopExtras.iconMeta[APP_PATH]?.openedAt).toBeTruthy();
    expect((await saved()).document.desktop.icons.some((icon) => icon.path === APP_PATH)).toBe(true);
    await waitFor(() => expect(document.querySelector("[data-new-app-badge]")).toBeNull());
  });

  it("keeps Undo available when removing the icon fails", async () => {
    let failures = 1;
    const flaky: DesktopExtrasClient = {
      load: (signal) => client.load(signal),
      update: (base, build) => failures-- > 0 ? Promise.reject(new Error("offline")) : client.update(base, build),
    };
    render(<Harness using={flaky} />);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Couldn't remove it from the Desktop.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(async () => expect((await saved()).document.desktop.icons.some((icon) => icon.path === APP_PATH)).toBe(false));
  });

  it("shows the arrival toast one slot above Sort's Undo, so they never overlap", async () => {
    render(<Harness />);
    await screen.findByText("Added to your desktop");
    expect(document.querySelector("[data-desktop-undo-toast]")?.getAttribute("data-toast-slot")).toBe("1");
  });
});
