// @vitest-environment jsdom
import React, { useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalQuickSearch } from "../../shell/src/components/terminal/TerminalQuickSearch";
import { TERMINAL_ADDRESS_OPEN_EVENT } from "../../shell/src/components/terminal/terminal-address-links";
import { useTerminalAgentEvents } from "../../shell/src/stores/terminal-agent-events";

const hit = {
  entry: {
    ref: { workspaceId: `tws_${"0".repeat(32)}`, tabId: `tt_${"3".padStart(32, "0")}` },
    name: "fix tests", space: "site", number: 3, localAddress: "site/3", status: "running",
    statusAt: new Date().toISOString(), cwd: "", updatedAt: new Date().toISOString(),
  },
  lineNumber: 41, line: "FAIL src/a.test.ts", before: [], after: [],
};

function Window() {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} data-testid="window">
      <button type="button">terminal</button>
      <TerminalQuickSearch containerRef={ref} />
    </div>
  );
}

const searches: string[] = [];
beforeEach(() => {
  searches.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/terminal/search")) {
      searches.push(url);
      return new Response(JSON.stringify({ hits: [hit], nextCursor: null, searchedTerminals: 1, partial: false, observedAt: new Date().toISOString() }));
    }
    return new Response("{}", { status: 200 });
  }));
});
afterEach(() => {
  cleanup();
  useTerminalAgentEvents.setState({ connected: false, tabs: {} });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openPanel(key: { key: string; shiftKey?: boolean }, label: string, query: string) {
  render(<Window />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  fireEvent.keyDown(screen.getByText("terminal"), { ...key, metaKey: true });
  fireEvent.change(screen.getByLabelText(label, { selector: "input" }), { target: { value: query } });
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  return screen.getByLabelText(label, { selector: "input" });
}

// Fault detected (review of #4089): the open callback kept only the hit, so
// ⌘Enter never split and "open at line" never scrolled; it also went to the
// whole page instead of this Terminal app.
describe("Terminal quick search results", () => {
  it("⌘Enter in ⌘P asks this Terminal app to open the result in a split, and sends the computer slug", async () => {
    const input = await openPanel({ key: "p" }, "Find terminal", "main:site/3");
    expect(searches[0]).toContain("computer=main");
    const opened = vi.fn();
    screen.getByTestId("window").addEventListener(TERMINAL_ADDRESS_OPEN_EVENT, (event) => opened((event as CustomEvent).detail));
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ sessionId: `${hit.entry.ref.workspaceId}:${hit.entry.ref.tabId}`, split: true }));
  });

  it("uses connected agent facts for the current computer when the directory only says running", async () => {
    const ref = hit.entry.ref;
    const name = `${ref.workspaceId}:${ref.tabId}`;
    const now = Date.now();
    useTerminalAgentEvents.setState({
      connected: true,
      tabs: { [name]: { ref, name: hit.entry.name, cwd: "", state: "live", agentFacts: { observedAtMs: now, report: { state: "blocked", kind: "permission", atMs: now } } } },
    });
    await openPanel({ key: "p" }, "Find terminal", "fix tests");
    fireEvent.click(screen.getByRole("button", { name: "Needs you" }));
    expect(screen.getByRole("option", { name: /fix tests.*Needs you/i })).toBeTruthy();

    act(() => useTerminalAgentEvents.setState({ connected: false }));
    expect(screen.queryByRole("option")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getByRole("option", { name: /fix tests.*running/i })).toBeTruthy();
  });

  it("Enter in ⌘⇧F asks to open the result at its line", async () => {
    const input = await openPanel({ key: "f", shiftKey: true }, "Search all terminal output", "FAIL");
    const opened = vi.fn();
    screen.getByTestId("window").addEventListener(TERMINAL_ADDRESS_OPEN_EVENT, (event) => opened((event as CustomEvent).detail));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ revealLine: "FAIL src/a.test.ts" }));
  });
});
