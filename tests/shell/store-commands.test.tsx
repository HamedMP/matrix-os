// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useCommandStore } from "../../shell/src/stores/commands";
import { useWebStoreCommands, useWebStoreLink, withMatrixStoreEntry } from "../../shell/src/components/store/use-web-store-launcher";
import { STORE_LINK_COOKIE } from "../../packages/contracts/src/store/index.js";
import { storeListingFromParams, storeListingFromPath, storeListingPath, storeViewFromPath } from "../../packages/ui/src/store/store-launch.js";

afterEach(() => { useCommandStore.getState().unregister(["action:open-matrix-store", "action:store-search", "action:store-my-apps", "action:store-updates", "action:store-publish"]); });

describe("Web ⌘K and launcher entries for the Matrix Store (R-UI-1, R-UI-3)", () => {
  it("registers Open Matrix Store only while the Store flag is on, and it opens __matrix-store__", () => {
    const opened: string[] = [];
    const { rerender, unmount } = renderHook(({ enabled }) => useWebStoreCommands(enabled, path => { opened.push(path); }), { initialProps: { enabled: false } });
    const find = () => useCommandStore.getState().commands.get("action:open-matrix-store");
    expect(find()).toBeUndefined();
    rerender({ enabled: true });
    const command = find();
    expect(command?.label).toBe("Open Matrix Store");
    expect(command?.keywords).toContain("store");
    command?.execute();
    expect(opened).toEqual(["__matrix-store__"]);
    rerender({ enabled: false });
    expect(find()).toBeUndefined();
    rerender({ enabled: true });
    useCommandStore.getState().commands.get("action:store-publish")?.execute();
    useCommandStore.getState().commands.get("action:store-my-apps")?.execute();
    expect(opened.slice(-2)).toEqual(["__matrix-store__:publishing", "__matrix-store__:my-apps"]);
    unmount();
  });

  it("adds one launcher entry when enabled and none when off", () => {
    expect(withMatrixStoreEntry([], false)).toEqual([]);
    const apps = withMatrixStoreEntry([], true);
    expect(apps.map(a => a.path)).toEqual(["__matrix-store__"]);
    expect(withMatrixStoreEntry(apps, true)).toHaveLength(1);
  });

  it("hides the legacy App Gallery entry while the Store is on, and keeps it when off (copy pass P1)", () => {
    const installed = [{ name: "App Gallery", path: "apps/app-gallery" }, { name: "Notes", path: "apps/notes" }];
    expect(withMatrixStoreEntry(installed, true).map(a => a.name)).toEqual(["Notes", "Matrix Store"]);
    expect(withMatrixStoreEntry(installed, false).map(a => a.name)).toEqual(["App Gallery", "Notes"]);
  });
});

/**
 * Codex r4 P1-14: the platform resolves a share link to `/?store=<listing id>` and a cookie with
 * the same id (sign-in and choosing a computer drop the query). The shell opens that listing.
 */
describe("a Store share link opens its listing on Web Desktop and Web Canvas", () => {
  const cookie = () => document.cookie;
  afterEach(() => {
    window.history.replaceState(null, "", "/");
    document.cookie = `${STORE_LINK_COOKIE}=; Max-Age=0; Path=/`;
  });

  function link(initialEnabled: boolean) {
    const opened: [string, string | undefined][] = [];
    const hook = renderHook(({ enabled }) => useWebStoreLink(enabled, (path, name) => { opened.push([path, name]); }), { initialProps: { enabled: initialEnabled } });
    return { opened, ...hook };
  }

  it("opens the listing named in the address once the Store is on, once, and takes it out of the address", () => {
    window.history.replaceState(null, "", "/?store=aaaaaaaaaaaa%3Agarden&utm_source=share");
    const { opened, rerender, unmount } = link(false);
    expect(opened).toEqual([]);
    expect(window.location.search).toBe("?store=aaaaaaaaaaaa%3Agarden&utm_source=share");
    rerender({ enabled: true });
    expect(opened).toEqual([["__matrix-store__:listing:aaaaaaaaaaaa:garden", "Matrix Store"]]);
    expect(window.location.search).toBe("?utm_source=share");
    // A re-render (the launcher callback changes identity) does not open it again.
    rerender({ enabled: true });
    expect(opened).toHaveLength(1);
    unmount();
  });

  it("opens the listing kept in the cookie when sign-in dropped the address, and clears the cookie", () => {
    document.cookie = `${STORE_LINK_COOKIE}=bbbbbbbbbbbb%3Agarden; Path=/`;
    const { opened, unmount } = link(true);
    expect(opened).toEqual([["__matrix-store__:listing:bbbbbbbbbbbb:garden", "Matrix Store"]]);
    expect(cookie()).not.toContain(STORE_LINK_COOKIE);
    unmount();
    // The next load of the shell opens nothing.
    expect(link(true).opened).toEqual([]);
  });

  it("opens nothing for a value that is not a listing id, and still clears it", () => {
    window.history.replaceState(null, "", "/?store=..%2F..%2Fetc");
    document.cookie = `${STORE_LINK_COOKIE}=%3Cscript%3E; Path=/`;
    const { opened } = link(true);
    expect(opened).toEqual([]);
    expect(window.location.search).toBe("");
    expect(cookie()).not.toContain(STORE_LINK_COOKIE);
  });

  it("the Store window path names the listing, and the Store view opens on it", () => {
    expect(storeListingPath("matrix:folio")).toBe("__matrix-store__:listing:matrix:folio");
    expect(storeListingFromPath("__matrix-store__:listing:matrix:folio")).toBe("matrix:folio");
    expect(storeViewFromPath("__matrix-store__:listing:matrix:folio")).toBe("discover");
    for (const path of ["__matrix-store__", "__matrix-store__:my-apps", "__matrix-store__:listing:", "__matrix-store__:listing:../x", undefined]) {
      expect(storeListingFromPath(path)).toBeUndefined();
    }
    expect(storeListingFromParams({ listing: "matrix:folio" })).toBe("matrix:folio");
    expect(storeListingFromParams({ view: "my-apps" })).toBeUndefined();
  });
});
