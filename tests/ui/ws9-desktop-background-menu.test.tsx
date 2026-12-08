// @vitest-environment jsdom
import React, { useMemo } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import { OsViewStateWithExtrasResponseSchema, type OsViewDesktopIcon } from "@matrix-os/contracts";
import { OsViewStateRepository } from "../../packages/gateway/src/os-view-state/repository.js";
import { createOsViewStateRoutes } from "../../packages/gateway/src/os-view-state/routes.js";
import {
  DesktopBackgroundContextMenu,
  DesktopContextMenu,
  buildAppMenuItems,
  openContextMenuFromKeyboard,
  createDesktopExtrasClient,
  createFetchDesktopExtrasTransport,
  useDesktopExtras,
  type DesktopExtrasClient,
} from "../../packages/ui/src/desktop";

const NAMES: Record<string, string> = { "__chat__": "Zebra chat", "__terminal__": "Alpha terminal", "__file-browser__": "Middle files" };

function Harness({ client, reloadKey }: { client: DesktopExtrasClient; reloadKey: number }) {
  const extras = useDesktopExtras(client, reloadKey);
  const icons: OsViewDesktopIcon[] = extras.state?.document.desktop.icons ?? [];
  const entries = useMemo(() => icons.map((icon) => ({ path: icon.path, name: NAMES[icon.path] ?? icon.path, kind: "App" })), [icons]);
  return (
    <DesktopBackgroundContextMenu
      extras={extras}
      entries={entries}
      bounds={{ width: 400, height: 600 }}
      handlers={{ tidy: () => {}, changeBackground: () => {} }}
    >
      <main aria-label="Desktop background" data-status={extras.status}>
        {[...icons].sort((a, b) => a.x - b.x || a.y - b.y).map((icon) => (
          <span key={icon.path} data-icon={icon.path}>{NAMES[icon.path] ?? icon.path}</span>
        ))}
      </main>
    </DesktopBackgroundContextMenu>
  );
}

describe("WS-9 Desktop background menu on the real gateway", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: OsViewStateRepository;
  let app: Hono;
  let patches: number;
  let client: DesktopExtrasClient;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new OsViewStateRepository(pglite.dialect);
    await repository.bootstrap();
    await repository.getOrCreate("owner-1");
    await repository.patch("owner-1", {
      baseRevision: 1,
      mutationId: `osvm_${"1".repeat(32)}`,
      patch: { desktop: { icons: [
        { path: "__chat__", x: 20, y: 20 },
        { path: "__terminal__", x: 20, y: 112 },
        { path: "__file-browser__", x: 20, y: 204 },
      ] } },
    });
    app = new Hono();
    app.route("/api/os-view-state", createOsViewStateRoutes({ repository, getOwnerId: () => "owner-1", desktopExtrasEnabled: () => true }));
    patches = 0;
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") patches += 1;
      const url = new URL(String(input));
      return app.request(`${url.pathname}${url.search}`, init);
    }) as typeof fetch;
    client = createDesktopExtrasClient(createFetchDesktopExtrasTransport("http://gateway.test", fetchFn));
  });

  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await repository.destroy();
  });

  function shownOrder(): string[] {
    return [...document.querySelectorAll("[data-icon]")].map((element) => element.textContent ?? "");
  }

  async function chooseSort(label: string) {
    fireEvent.contextMenu(screen.getByLabelText("Desktop background"));
    const sortBy = await screen.findByRole("menuitem", { name: /Sort by/ });
    fireEvent.keyDown(sortBy, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: label }));
  }

  it("sorts by name in one persisted patch, and Undo puts the saved positions back", async () => {
    render(<Harness client={client} reloadKey={0} />);
    await waitFor(() => expect(screen.getByLabelText("Desktop background").dataset.status).toBe("ready"));
    expect(shownOrder()).toEqual(["Zebra chat", "Alpha terminal", "Middle files"]);

    await chooseSort("Name");
    await waitFor(() => expect(shownOrder()).toEqual(["Alpha terminal", "Middle files", "Zebra chat"]));
    await screen.findByText("Sorted by name");
    expect(patches).toBe(1);

    const saved = OsViewStateWithExtrasResponseSchema.parse(await (await app.request("/api/os-view-state?include=desktopExtras")).json());
    expect(saved.desktopExtras.preferences.sortBy).toBe("name");
    const byPath = new Map(saved.document.desktop.icons.map((icon) => [icon.path, icon]));
    expect(byPath.get("__terminal__")!.y).toBeLessThan(byPath.get("__file-browser__")!.y);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(shownOrder()).toEqual(["Zebra chat", "Alpha terminal", "Middle files"]));
    const restored = OsViewStateWithExtrasResponseSchema.parse(await (await app.request("/api/os-view-state?include=desktopExtras")).json());
    expect(restored.document.desktop.icons).toEqual([
      { path: "__chat__", x: 20, y: 20 },
      { path: "__terminal__", x: 20, y: 112 },
      { path: "__file-browser__", x: 20, y: 204 },
    ]);
    expect(restored.desktopExtras.preferences.sortBy).toBeNull();
  });

  it("persists Hide desktop icons and reads it back after a reload", async () => {
    const { rerender } = render(<Harness client={client} reloadKey={0} />);
    await waitFor(() => expect(screen.getByLabelText("Desktop background").dataset.status).toBe("ready"));
    fireEvent.contextMenu(screen.getByLabelText("Desktop background"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Hide desktop icons" }));
    await waitFor(() => expect(patches).toBe(1));
    rerender(<Harness client={client} reloadKey={1} />);
    fireEvent.contextMenu(screen.getByLabelText("Desktop background"));
    expect(await screen.findByRole("menuitem", { name: "Show desktop icons" })).toBeTruthy();
  });

  it("falls back to the host's items when the gate is off (503)", async () => {
    const offApp = new Hono();
    offApp.route("/api/os-view-state", createOsViewStateRoutes({ repository, getOwnerId: () => "owner-1", desktopExtrasEnabled: () => false }));
    const offClient = createDesktopExtrasClient(createFetchDesktopExtrasTransport("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      return offApp.request(`${url.pathname}${url.search}`, init);
    }) as typeof fetch));
    render(<Harness client={offClient} reloadKey={0} />);
    await waitFor(() => expect(screen.getByLabelText("Desktop background").dataset.status).toBe("unavailable"));
    fireEvent.contextMenu(screen.getByLabelText("Desktop background"));
    await screen.findByRole("menu");
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Tidy up", "Change background…"]);
  });
});

describe("WS-9 app icon menu keyboard access", () => {
  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("opens with ⇧F10 and focuses the first item", async () => {
    const opened: string[] = [];
    render(
      <DesktopContextMenu items={buildAppMenuItems("Notes", { open: () => opened.push("open"), remove: () => {} })}>
        <button
          type="button"
          onKeyDown={(event) => { openContextMenuFromKeyboard(event); }}
        >
          Notes
        </button>
      </DesktopContextMenu>,
    );
    const trigger = screen.getByRole("button", { name: "Notes" });
    await act(async () => {
      fireEvent.keyDown(trigger, { key: "F10", shiftKey: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const first = await screen.findByRole("menuitem", { name: "Open" });
    await waitFor(() => expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true));
    fireEvent.click(first);
    expect(opened).toEqual(["open"]);
  });
});
