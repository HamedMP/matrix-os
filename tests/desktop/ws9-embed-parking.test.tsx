// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EmbedHost from "../../desktop/src/renderer/src/features/embeds/EmbedHost";
import { EMBED_PARK_MAX, EMBED_PARK_TTL_MS, parkedEmbedCount, releaseAllParkedEmbeds } from "../../desktop/src/renderer/src/features/embeds/embed-parking";
import { invoke } from "../../desktop/src/renderer/src/lib/operator";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";

vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({
  invoke: vi.fn(),
  onEvent: vi.fn(() => () => undefined),
}));

const calls = (channel: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === channel).map(([, payload]) => payload as Record<string, unknown>);

describe("WS-9 embeds survive a Desktop ↔ Studio switch (#4137)", () => {
  let count = 0;
  beforeEach(() => {
    count = 0;
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (channel: string) => channel === "embed:open" ? { embedId: `view-${++count}`, state: "ready" } : { ok: true });
    useConnection.setState({ runtimeSlot: "primary", authGeneration: 1 } as never);
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  });
  afterEach(() => {
    cleanup();
    releaseAllParkedEmbeds();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("detaches instead of closing while the tab stays open, and re-attaches the same view on the next mount", async () => {
    const first = render(<EmbedHost kind="app" slug="notes" persistKey="tab-1" isOpen={() => true} />);
    await waitFor(() => expect(calls("embed:open")).toHaveLength(1));
    await waitFor(() => expect(calls("embed:set-active").length).toBeGreaterThan(0));
    first.unmount();
    expect(calls("embed:close")).toHaveLength(0);
    expect(parkedEmbedCount()).toBe(1);

    render(<EmbedHost kind="app" slug="notes" persistKey="tab-1" isOpen={() => true} />);
    await waitFor(() => expect(calls("embed:set-active").at(-1)).toEqual({ embedId: "view-1", active: true }));
    expect(calls("embed:open")).toHaveLength(1);
    expect(parkedEmbedCount()).toBe(0);
  });

  it("closes at once when the tab itself closed", async () => {
    const view = render(<EmbedHost kind="app" slug="notes" persistKey="tab-1" isOpen={() => false} />);
    await waitFor(() => expect(calls("embed:open")).toHaveLength(1));
    await waitFor(() => expect(calls("embed:set-active").length).toBeGreaterThan(0));
    view.unmount();
    expect(calls("embed:close")).toEqual([{ embedId: "view-1" }]);
    expect(parkedEmbedCount()).toBe(0);
  });

  it("closes a parked view after the TTL, and never re-attaches it for another computer", async () => {
    const view = render(<EmbedHost kind="app" slug="notes" persistKey="tab-1" isOpen={() => true} />);
    await waitFor(() => expect(calls("embed:set-active").length).toBeGreaterThan(0));
    view.unmount();
    act(() => { useConnection.setState({ runtimeSlot: "build" } as never); });
    expect(calls("embed:close")).toEqual([{ embedId: "view-1" }]);

    vi.useFakeTimers();
    const again = render(<EmbedHost kind="app" slug="notes" persistKey="tab-2" isOpen={() => true} />);
    await vi.waitFor(() => expect(calls("embed:set-active").some((call) => call.embedId === "view-2")).toBe(true));
    again.unmount();
    expect(parkedEmbedCount()).toBe(1);
    act(() => { vi.advanceTimersByTime(EMBED_PARK_TTL_MS + 1); });
    expect(calls("embed:close").at(-1)).toEqual({ embedId: "view-2" });
  });

  it(`keeps at most ${EMBED_PARK_MAX} parked views, closing the oldest`, async () => {
    for (let index = 0; index <= EMBED_PARK_MAX; index += 1) {
      const view = render(<EmbedHost kind="app" slug={`app-${index}`} persistKey={`tab-${index}`} isOpen={() => true} />);
      await waitFor(() => expect(calls("embed:set-active").some((call) => call.embedId === `view-${index + 1}`)).toBe(true));
      view.unmount();
    }
    expect(parkedEmbedCount()).toBe(EMBED_PARK_MAX);
    expect(calls("embed:close")).toEqual([{ embedId: "view-1" }]);
  });
});

describe("WS-9 tab embed persistence (#4137)", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (channel: string) => channel === "embed:open" ? { embedId: "view-tab", state: "ready" } : { ok: true });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    useConnection.setState({ runtimeSlot: "primary", authGeneration: 1 } as never);
  });
  afterEach(() => {
    cleanup();
    releaseAllParkedEmbeds();
    vi.unstubAllGlobals();
  });

  it("closes a parked page when its tab closes while it is parked", async () => {
    const { useTabs } = await import("../../desktop/src/renderer/src/stores/tabs");
    const { tabEmbedPersistence } = await import("../../desktop/src/renderer/src/features/embeds/tab-embed-persistence");
    useTabs.setState({ tabs: [{ id: "browser-1", kind: "browser", title: "Browser" }] } as never);
    const view = render(<EmbedHost kind="browser" url="https://example.com/" {...tabEmbedPersistence("browser-1", "page-1")} />);
    await waitFor(() => expect(calls("embed:set-active").length).toBeGreaterThan(0));
    view.unmount();
    expect(parkedEmbedCount()).toBe(1);
    act(() => { useTabs.setState({ tabs: [] } as never); });
    expect(parkedEmbedCount()).toBe(0);
    expect(calls("embed:close")).toEqual([{ embedId: "view-tab" }]);
  });
});
