// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalSearchResult } from "@matrix-os/contracts/terminal-search";
import { createFanoutCache, SearchAllPanel, type SearchComputer } from "../../packages/ui/src/terminal-search";

afterEach(() => { cleanup(); vi.useRealTimers(); });
// jsdom lacks what the shared (Radix) Select calls when its menu opens.
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
const NOW = Date.parse("2026-12-08T02:00:00.000Z");

function hit(n: number, line: string, agent?: string) {
  return {
    entry: {
      ref: { workspaceId: `tws_${"0".repeat(32)}`, tabId: `tt_${String(n).padStart(32, "0")}` },
      name: `tab ${n}`, space: "matrix-os", number: n, localAddress: `matrix-os/${n}`, status: "running" as const,
      statusAt: "2026-12-08T01:59:58.000Z", cwd: "", updatedAt: "2026-12-08T01:59:58.000Z", ...(agent ? { agent } : {}),
    },
    lineNumber: 41, line, before: ["l38", "l39", "l40"], after: ["l42", "l43", "l44"],
  };
}
const result = (hits: ReturnType<typeof hit>[]): TerminalSearchResult => ({ hits, nextCursor: null, searchedTerminals: 1, partial: false, observedAt: "2026-12-08T02:00:00.000Z" });

async function type(text: string) {
  fireEvent.change(screen.getByLabelText("Search all terminal output", { selector: "input" }), { target: { value: text } });
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
}

describe("SearchAllPanel", () => {
  it("searches the palette query on open and masks the query and terminal output from replay", async () => {
    vi.useFakeTimers({ now: NOW });
    const search = vi.fn(async () => result([hit(1, "deploy failed")]));
    render(<SearchAllPanel initialQuery="deploy" computers={[{ slug: "main", label: "Main computer", search }]}
      onOpen={() => undefined} onClose={() => undefined} now={NOW} />);
    expect(screen.getByLabelText("Search all terminal output", { selector: "input" })).toHaveProperty("value", "deploy");
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(search).toHaveBeenCalledWith("deploy", expect.any(AbortSignal), {});
    expect(screen.getByLabelText("Preview").closest(".ph-no-capture")).toBe(
      screen.getByRole("dialog", { name: "Search all terminal output" }),
    );
  });

  it("filters by computer, last 24h, agents only", async () => {
    vi.useFakeTimers({ now: NOW });
    const main = vi.fn(async () => result([hit(1, "deploy failed")]));
    const mac = vi.fn(async () => result([]));
    const computers: SearchComputer[] = [{ slug: "main", label: "Main computer", search: main }, { slug: "mac", label: "This Mac", search: mac }];
    const { container } = render(<SearchAllPanel computers={computers} onOpen={() => undefined} onClose={() => undefined} now={NOW} />);
    // Fault detected (review of #4089): the computer filter was a native select
    // styled to look like the shared one; it is the shared Select now.
    expect(container.querySelector("select")).toBeNull();
    const trigger = screen.getByLabelText("Computer");
    expect(trigger.getAttribute("data-slot")).toBe("select-trigger");
    expect(trigger.textContent).toContain("All computers");
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "Main computer" }));
    expect(screen.getByLabelText("Computer").textContent).toContain("Main computer");
    fireEvent.click(screen.getByLabelText("Last 24 h"));
    fireEvent.click(screen.getByLabelText("Agents only"));
    await type("deploy");
    expect(mac).not.toHaveBeenCalled();
    expect(main).toHaveBeenLastCalledWith("deploy", expect.any(AbortSignal), { since: "2026-12-07T02:00:00.000Z", agentsOnly: true });
  });

  it("preview shows ±3 lines with line numbers and the hit highlighted; Enter opens at the line", async () => {
    vi.useFakeTimers({ now: NOW });
    const onOpen = vi.fn();
    render(<SearchAllPanel computers={[{ slug: "main", label: "Main computer", search: async () => result([hit(3, "Error: deploy failed")]) }]} onOpen={onOpen} onClose={() => undefined} now={NOW} />);
    await type("deploy");
    const preview = screen.getByLabelText("Preview");
    expect(preview.textContent).toContain("38l38");
    expect(preview.textContent).toContain("44l44");
    expect(preview.querySelector("[data-hit='true'] mark")?.textContent).toBe("deploy");
    expect(screen.getByText("matrix-os › tab 3 · line 41")).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("Search all terminal output", { selector: "input" }), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ address: "main:matrix-os/3", line: 41 }));
  });

  it("offline computer returns cached hits marked last seen, with the offline footer", async () => {
    vi.useFakeTimers({ now: NOW });
    const cache = createFanoutCache();
    let online = true;
    const computers: SearchComputer[] = [
      { slug: "main", label: "Main computer", search: async () => result([hit(1, "deploy ok")]) },
      { slug: "box", label: "office-box", search: async () => { if (!online) throw new Error("offline"); return result([hit(2, "deploy queued")]); } },
    ];
    const { unmount } = render(<SearchAllPanel computers={computers} onOpen={() => undefined} onClose={() => undefined} now={NOW} cache={cache} />);
    await type("deploy");
    expect(screen.getByText("2 matches · 2 computers")).toBeTruthy();
    unmount();
    online = false;
    render(<SearchAllPanel computers={computers} onOpen={() => undefined} onClose={() => undefined} now={NOW + 5 * 60_000 + 1_000} cache={cache} />);
    await type("deploy");
    expect(screen.getByText(/last seen 5m/)).toBeTruthy();
    expect(screen.getByText(/Offline computers show their last synced output/)).toBeTruthy();
    expect(screen.getByText("2 matches · 1 computer · Searched 1 of 2 computers")).toBeTruthy();
  });
});
