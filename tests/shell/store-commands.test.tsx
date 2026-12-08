// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useCommandStore } from "../../shell/src/stores/commands";
import { useWebStoreCommands, withMatrixStoreEntry } from "../../shell/src/components/store/use-web-store-launcher";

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
