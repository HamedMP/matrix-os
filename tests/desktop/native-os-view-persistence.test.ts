import { describe, expect, it } from "vitest";
import {
  nativeTabOsViewPath,
  nativeOsViewPatch,
} from "@desktop/renderer/src/features/desktop-shell/native-os-view-persistence";

describe("Electron Desktop OS-view persistence projection", () => {
  it.each([["matrix-browser", "__browser__"], ["matrix-cloud-desktop", "__cloud-desktop__"]])("persists product identity %s under its canonical destination", (appIdentity, path) => {
    expect(nativeTabOsViewPath({ id: appIdentity, kind: "app", slug: "browser-lab", appIdentity, title: "Product", closable: true }, [])).toBe(path);
  });
  it("uses the same canonical built-in paths as Web Desktop", () => {
    expect(nativeTabOsViewPath({ id: "chat", kind: "work", title: "Chat", closable: false }, [])).toBe("__chat__");
    expect(nativeTabOsViewPath({ id: "files", kind: "files", title: "Files", closable: false }, [])).toBe("__file-browser__");
    expect(nativeTabOsViewPath({ id: "term", kind: "terminal", title: "Terminal", sessionName: "calm-cedar", closable: true }, []))
      .toBe("__terminal__:calm-cedar");
  });

  it.each(["Plugins", "Connect Apps"])("preserves the canonical shortcut path for %s windows", title => {
    expect(nativeTabOsViewPath({ id: "apps", kind: "settings", title, closable: false }, [])).toBe("__plugins__");
  });

  it("projects app state separately from Desktop geometry", () => {
    const tab = { id: "chat", kind: "work" as const, title: "Chat", closable: false };
    const patch = nativeOsViewPatch({
      tabs: [tab],
      surfaces: {
        chat: {
          tabId: "chat",
          mode: "minimized",
          restoreMode: "window",
          bounds: { x: 12, y: 18, width: 900, height: 640 },
          zIndex: 10,
        },
      },
      installedApps: [],
      mode: "desktop",
      canonicalGeometry: {
        __chat__: { x: 200, y: 160, width: 900, height: 640 },
      },
    });

    expect(patch.apps).toEqual([{ path: "__chat__", title: "Chat", state: "minimized" }]);
    expect(patch.desktop?.windows).toEqual([
      { path: "__chat__", x: 200, y: 160, width: 900, height: 640 },
    ]);
  });
});

describe("WS-9 registered tab paths (#4137)", () => {
  it("saves a registered surface's window under its path and reopens it from that path", async () => {
    const { registerNativeTabPathAdapter, openNativeTabFromOsViewPath } = await import("@desktop/renderer/src/features/desktop-shell/native-os-view-persistence");
    const reopened: string[] = [];
    // The shape WS-3 registers for `{ kind: "studio", studioRef: { kind: "builtin", path } }` tabs.
    const unregister = registerNativeTabPathAdapter({
      pathFor: (tab) => tab.id.startsWith("studio:") ? tab.id.slice("studio:".length) : null,
      open: (path) => { if (path !== "__brain__") return false; reopened.push(path); return true; },
    });
    try {
      const tab = { id: "studio:__brain__", kind: "browser" as const, title: "Brain", closable: true };
      expect(nativeTabOsViewPath(tab, [])).toBe("__brain__");
      const patch = nativeOsViewPatch({
        tabs: [tab],
        surfaces: { [tab.id]: { tabId: tab.id, mode: "minimized", restoreMode: "window", bounds: { x: 40, y: 50, width: 700, height: 500 }, zIndex: 3 } },
        installedApps: [],
        mode: "desktop",
        canonicalGeometry: {},
      });
      expect(patch.apps).toEqual([{ path: "__brain__", title: "Brain", state: "minimized" }]);
      expect(patch.desktop?.windows).toEqual([{ path: "__brain__", x: 40, y: 50, width: 700, height: 500 }]);
      expect(openNativeTabFromOsViewPath("__brain__")).toBe(true);
      expect(openNativeTabFromOsViewPath("__team__")).toBe(false);
      expect(reopened).toEqual(["__brain__"]);
    } finally {
      unregister();
    }
    expect(nativeTabOsViewPath({ id: "studio:__brain__", kind: "browser", title: "Brain", closable: true }, [])).toBeNull();
  });
});
