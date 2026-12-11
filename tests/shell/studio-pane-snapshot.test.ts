// Sidebar option A slice 2, Web source: the Terminal windows' pane trees as read-only split snapshots.
// Faults detected: a one-pane tab listed as a split; Herdr or pending panes counted as terminals; a closed window's
// splits lingering; the snapshot store growing past its cap.
import { afterEach, describe, expect, it } from "vitest";
import { webPaneSplits } from "../../shell/src/components/terminal/studio-pane-snapshot";
import { MAX_PANE_SNAPSHOT_WINDOWS, allWebPaneSplits, useWebPaneSnapshots } from "../../shell/src/stores/studio/web-pane-snapshots";
import type { Tab } from "../../shell/src/components/terminal/terminal-layout";

const ref = (n: number) => `tws_${"a".repeat(32)}:tt_${String(n).padStart(32, "0")}`;
const pane = (id: string, sessionId?: string) => ({ type: "pane" as const, id, cwd: "projects", ...(sessionId ? { sessionId } : {}) });

afterEach(() => useWebPaneSnapshots.setState({ windows: {}, order: [], focusedPanes: {} }));

describe("Web pane snapshots", () => {
  it("lists tabs with two or more canonical terminal panes, origin first", () => {
    const tabs: Tab[] = [
      { id: "solo", label: "a", paneTree: pane("p0", ref(1)) },
      { id: "split", label: "gateway", paneTree: { type: "split", direction: "horizontal", ratio: 0.5, children: [
        pane("p1", ref(2)),
        { type: "split", direction: "vertical", ratio: 0.5, children: [pane("p2", ref(3)), { type: "split", direction: "vertical", ratio: 0.5, children: [pane("p3"), pane("p4", "herdr:legacy")] }] },
      ] } },
    ];
    expect(webPaneSplits("w1", tabs)).toEqual([
      { id: "w1:split", originTerminalId: ref(2), panes: [{ paneId: "p1", terminalId: ref(2) }, { paneId: "p2", terminalId: ref(3) }] },
    ]);
  });

  it("publishes per window, clears on close, and keeps at most the window cap", () => {
    const store = useWebPaneSnapshots.getState();
    const split = { id: "x", originTerminalId: "tws_a:tt_1", panes: [{ paneId: "a", terminalId: "tws_a:tt_1" }, { paneId: "b", terminalId: "tws_a:tt_2" }] };
    store.publish("w1", [split]);
    const before = useWebPaneSnapshots.getState().windows;
    store.publish("w1", [split]);
    expect(useWebPaneSnapshots.getState().windows).toBe(before);
    expect(allWebPaneSplits(useWebPaneSnapshots.getState().windows, useWebPaneSnapshots.getState().order)).toEqual([split]);
    store.clear("w1");
    expect(useWebPaneSnapshots.getState().order).toEqual([]);
    for (let i = 0; i < MAX_PANE_SNAPSHOT_WINDOWS + 5; i++) store.publish(`w${i}`, [split]);
    expect(Object.keys(useWebPaneSnapshots.getState().windows)).toHaveLength(MAX_PANE_SNAPSHOT_WINDOWS);
  });
});
