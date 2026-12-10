// Spec 2789 §19 (ENG-767): a shared-item tab left open in Electron comes back after a restart with its exact ref.
// Outcome: the os-view layout saves `__shared__:<locator>`, and restore re-parses it with StudioTabRefSchema.
// Faults detected: a shared tab not saved (null path) or saved lossily (generation, runtime or incarnation dropped); a
// tampered or partial saved path reopening a tab; a non-shared tab claimed by the adapter.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));

import type { StudioSharedTabRef } from "@matrix-os/contracts/studio";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { studioSharedNativeTabPathAdapter } from "@desktop/renderer/src/features/studio/studio-shared-path-adapter";

const REF: StudioSharedTabRef = {
  kind: "shared", resourceKind: "terminal", scopeId: "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a", runtimeId: "vps:0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f",
  ownerId: "user_Owner", authorityGeneration: 4, terminalIncarnation: "inc_7f3a",
};

beforeEach(() => useTabs.setState({ tabs: [], activeTabId: null }));

describe("studio shared native path adapter", () => {
  it("round-trips a shared tab through its saved path", () => {
    const path = studioSharedNativeTabPathAdapter.pathFor({ kind: "studio", studioRef: REF });
    expect(path).toMatch(/^__shared__:/);
    expect(studioSharedNativeTabPathAdapter.open(path!)).toBe(true);
    expect(useTabs.getState().tabs).toHaveLength(1);
    expect(useTabs.getState().tabs[0]).toMatchObject({ kind: "studio", title: "Shared item", studioRef: REF });
    // A second restore of the same scope focuses the one tab.
    expect(studioSharedNativeTabPathAdapter.open(path!)).toBe(true);
    expect(useTabs.getState().tabs).toHaveLength(1);
  });

  it("claims only shared tabs", () => {
    expect(studioSharedNativeTabPathAdapter.pathFor({ kind: "studio", studioRef: { kind: "builtin", computerId: "local", path: "__brain__" } })).toBeNull();
    expect(studioSharedNativeTabPathAdapter.pathFor({ kind: "notes" })).toBeNull();
  });

  it.each(["__shared__", "__shared__:kind=chat", "__shared__:kind=app&scope=x", "__brain__", `${"__shared__:"}${"a".repeat(3000)}`])("skips %s on restore", (path) => {
    expect(studioSharedNativeTabPathAdapter.open(path)).toBe(false);
    expect(useTabs.getState().tabs).toHaveLength(0);
  });
});
