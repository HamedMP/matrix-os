// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultDesktopExtras, createDefaultOsViewDocument, type OsViewStateWithExtrasResponse } from "@matrix-os/contracts";
import {
  appSlugFromPath,
  moveAppReferencesPatch,
  renamedAppPath,
  useDesktopExtras,
  type DesktopExtrasClient,
  type DesktopExtrasHandle,
} from "../../packages/ui/src/desktop";

const state = (revision: number, iconSize: "s" | "m" | "l" = "m"): OsViewStateWithExtrasResponse => ({
  revision,
  document: createDefaultOsViewDocument(),
  desktopExtras: { ...createDefaultDesktopExtras(), preferences: { ...createDefaultDesktopExtras().preferences, iconSize } },
  updatedAt: "2026-12-08T00:00:00.000Z",
});

describe("WS-9 app references follow a rename", () => {
  it("reads the saved slug from the path, never the display name", () => {
    expect(appSlugFromPath("apps/pomodoro/index.html")).toBe("pomodoro");
    expect(appSlugFromPath("/files/apps/pomodoro/dist/index.html")).toBe("pomodoro");
    expect(appSlugFromPath("__chat__")).toBeNull();
    expect(renamedAppPath("apps/pomodoro/index.html", "focus-timer")).toBe("apps/focus-timer/index.html");
  });

  it("moves the icon, dock pin and icon record to the new path", () => {
    const latest = state(3);
    latest.document.desktop.icons = [{ path: "apps/pomodoro/index.html", x: 20, y: 20 }];
    latest.document.pinnedApps = ["apps/pomodoro/index.html"];
    latest.desktopExtras.iconMeta = { "apps/pomodoro/index.html": { addedAt: "2026-12-08T00:00:00.000Z" } };
    const patch = moveAppReferencesPatch(latest, "apps/pomodoro/index.html", "apps/focus-timer/index.html")!;
    expect(patch.desktop?.icons).toEqual([{ path: "apps/focus-timer/index.html", x: 20, y: 20 }]);
    expect(patch.pinnedApps).toEqual(["apps/focus-timer/index.html"]);
    expect(patch.desktopExtras?.iconMeta).toEqual({ "apps/pomodoro/index.html": null, "apps/focus-timer/index.html": { addedAt: "2026-12-08T00:00:00.000Z" } });
    expect(moveAppReferencesPatch(latest, "apps/other/index.html", "apps/x/index.html")).toBeNull();
  });
});

describe("WS-9 desktop extras writes", () => {
  afterEach(cleanup);

  function harness(client: DesktopExtrasClient) {
    const handle: { current: DesktopExtrasHandle | null } = { current: null };
    function Probe() {
      handle.current = useDesktopExtras(client, 0);
      return <p data-size={handle.current.state?.desktopExtras.preferences.iconSize ?? ""} />;
    }
    render(<Probe />);
    return handle;
  }

  it("never lets an older write reply replace a newer one", async () => {
    let revision = 1;
    const replies: Array<() => void> = [];
    const client: DesktopExtrasClient = {
      load: async () => state(revision),
      update: (base, build) => new Promise((resolve) => {
        const patch = build(base)!;
        revision += 1;
        const committed = { ...state(revision, patch.desktopExtras!.preferences!.iconSize!), revision };
        replies.push(() => resolve(committed));
      }),
    };
    const handle = harness(client);
    await waitFor(() => expect(handle.current?.status).toBe("ready"));
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = handle.current!.update(() => ({ desktopExtras: { preferences: { iconSize: "s" } } }));
      second = handle.current!.update(() => ({ desktopExtras: { preferences: { iconSize: "l" } } }));
    });
    expect(document.querySelector("p")?.getAttribute("data-size")).toBe("l");
    // Writes run one at a time: the second starts only after the first answered.
    await waitFor(() => expect(replies).toHaveLength(1));
    await act(async () => { replies[0]!(); await first; });
    await waitFor(() => expect(replies).toHaveLength(2));
    await act(async () => { replies[1]!(); await second; });
    expect(document.querySelector("p")?.getAttribute("data-size")).toBe("l");
  });

  it("shows the last confirmed value again when a write fails and the reload fails too", async () => {
    let loads = 0;
    const client: DesktopExtrasClient = {
      load: async () => { loads += 1; if (loads > 1) throw new Error("offline"); return state(1, "m"); },
      update: async () => { throw new Error("offline"); },
    };
    const handle = harness(client);
    await waitFor(() => expect(handle.current?.status).toBe("ready"));
    let saved!: boolean;
    await act(async () => { saved = await handle.current!.update(() => ({ desktopExtras: { preferences: { iconSize: "l" } } })); });
    expect(saved).toBe(false);
    expect(document.querySelector("p")?.getAttribute("data-size")).toBe("m");
  });
});

describe("WS-9 rename moves folder membership too", () => {
  it("renames the app inside its folder", () => {
    const latest = state(4);
    latest.desktopExtras.folders = [{ folderId: `osvf_${"1".repeat(32)}`, name: "Work", items: ["apps/pomodoro/index.html"], x: 20, y: 20 }];
    const patch = moveAppReferencesPatch(latest, "apps/pomodoro/index.html", "apps/focus/index.html")!;
    expect(patch.desktopExtras?.folders?.[0]?.items).toEqual(["apps/focus/index.html"]);
  });
});
