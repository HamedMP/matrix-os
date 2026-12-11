import { beforeEach, describe, expect, it, vi } from "vitest";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { BRAIN_BUILTIN_PATH } from "@matrix-os/ui/brain-studio";
import { applyDesktopBrainAskRequest, desktopBrainAskRequest, openDesktopBrainAsk } from "@desktop/renderer/src/features/brain/open-desktop-brain-ask";
import { advanceRuntimeGeneration } from "@desktop/renderer/src/stores/runtime-generation";
import { useTabs } from "@desktop/renderer/src/stores/tabs";

vi.mock("@desktop/renderer/src/stores/connection", () => ({ useConnection: { getState: () => ({ runtimeSlot: "build" }) } }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));

describe("Electron Brain completion destination", () => {
  beforeEach(() => useTabs.setState({ tabs: [], activeTabId: null }));

  it("reuses the ordinary Brain tab for every Ask invocation", () => {
    const tabs = useTabs.getState();
    const base = { kind: "builtin" as const, computerId: STUDIO_LOCAL_COMPUTER_ID, path: BRAIN_BUILTIN_PATH };
    const id = tabs.openTab({ kind: "studio", title: "Brain", studioRef: base });
    expect(openDesktopBrainAsk()).toBe(true);
    expect(useTabs.getState().tabs.map((tab) => tab.id)).toEqual([id]);
    expect(useTabs.getState().activeTabId).toBe(id);
    const first = useTabs.getState().tabs[0]?.studioRef;
    expect(first).toEqual(base);
    expect(first).not.toBe(base);
    expect(desktopBrainAskRequest(first)).toBe(first);
    expect(openDesktopBrainAsk()).toBe(true);
    expect(useTabs.getState().tabs.map((tab) => tab.id)).toEqual([id]);
    const second = useTabs.getState().tabs[0]?.studioRef;
    expect(second).not.toBe(first);
    expect(second).toEqual(base);
    expect(desktopBrainAskRequest(second)).toBe(second);
    expect(desktopBrainAskRequest(first)).toBeUndefined();
    advanceRuntimeGeneration();
    expect(desktopBrainAskRequest(second)).toBeUndefined();
  });

  it("retires an applied request while preserving a newer invocation", () => {
    openDesktopBrainAsk();
    const first = useTabs.getState().tabs[0]?.studioRef;
    expect(first).toBeDefined();
    const navigate = vi.fn(() => {
      expect(desktopBrainAskRequest(first)).toBe(first);
      openDesktopBrainAsk();
    });
    applyDesktopBrainAskRequest(first!, navigate);
    expect(navigate).toHaveBeenCalledOnce();
    expect(desktopBrainAskRequest(first)).toBeUndefined();

    const second = useTabs.getState().tabs[0]?.studioRef;
    expect(second).toBeDefined();
    expect(desktopBrainAskRequest(second)).toBe(second);
    const next = vi.fn();
    applyDesktopBrainAskRequest(second!, next);
    expect(desktopBrainAskRequest(second)).toBeUndefined();
    applyDesktopBrainAskRequest(second!, next);
    expect(next).toHaveBeenCalledOnce();
  });
});
