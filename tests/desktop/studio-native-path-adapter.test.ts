// Outcome: a registered page (Brain, Team, …) left open in Desktop comes back after a restart.
// Faults detected: registered tabs never saved (null path), an unregistered or retired path reopened as a
// blank tab, a non-Studio tab claimed by the adapter.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));

import { registerTabSurface, tabSurfaces } from "@matrix-os/ui/studio";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { studioNativeTabPathAdapter } from "@desktop/renderer/src/features/studio/studio-native-path-adapter";

beforeEach(() => useTabs.setState({ tabs: [], activeTabId: null }));
afterEach(() => tabSurfaces.clear());

describe("studio native path adapter", () => {
  it("saves a registered built-in by its path and ignores other tabs", () => {
    expect(studioNativeTabPathAdapter.pathFor({ kind: "studio", studioRef: { kind: "builtin", computerId: "local", path: "__brain__" } })).toBe("__brain__");
    expect(studioNativeTabPathAdapter.pathFor({ kind: "studio", studioRef: { kind: "computer", computerId: "computer:main" } })).toBeNull();
    expect(studioNativeTabPathAdapter.pathFor({ kind: "notes" })).toBeNull();
  });

  it("restores only registered surfaces", () => {
    registerTabSurface({ id: "brain", kind: "builtin", path: "__brain__", title: "Brain", component: () => null });
    expect(studioNativeTabPathAdapter.open("__brain__")).toBe(true);
    expect(useTabs.getState().tabs[0]).toMatchObject({ kind: "studio", title: "Brain", studioRef: { kind: "builtin", path: "__brain__" } });
    expect(studioNativeTabPathAdapter.open("__nobody__")).toBe(false);
    expect(studioNativeTabPathAdapter.open("__workspace__")).toBe(false);
    expect(useTabs.getState().tabs).toHaveLength(1);
  });
});
