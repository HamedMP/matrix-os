// @vitest-environment jsdom
import React, { useRef } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ATTACH_ONLY_NOTE } from "../../packages/ui/src/terminal-search";
import { TerminalAddressHoverLayer } from "../../shell/src/components/terminal/TerminalAddressHoverLayer";
import {
  TERMINAL_ADDRESS_HOVER_EVENT,
  TERMINAL_ADDRESS_LEAVE_EVENT,
} from "../../shell/src/components/terminal/terminal-address-links";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const entry = {
  ref: { workspaceId: `tws_${"0".repeat(32)}`, tabId: `tt_${"3".padStart(32, "0")}` },
  name: "fix tests", space: "site", number: 3, localAddress: "site/3", status: "blocked",
  statusAt: new Date().toISOString(), cwd: "projects/site", updatedAt: new Date().toISOString(),
};

function Window({ label }: { label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref}>
      <div data-testid={`${label}-terminal`} />
      <TerminalAddressHoverLayer containerRef={ref} />
    </div>
  );
}

function fire(target: Element, name: string, detail: unknown) {
  act(() => { target.dispatchEvent(new CustomEvent(name, { detail, bubbles: true })); });
}

// Fault detected (review of #4088): nothing mounted the hover card, so
// hovering an address in a terminal never showed its target.
describe("terminal address hover card", () => {
  it("opens after hover intent in the window holding the link, and closes after leaving", () => {
    vi.useFakeTimers();
    render(<><Window label="one" /><Window label="two" /></>);
    fire(screen.getByTestId("one-terminal"), TERMINAL_ADDRESS_HOVER_EVENT, { address: "main:site/3", entry, clientX: 10, clientY: 10 });
    act(() => { vi.advanceTimersByTime(300); });
    const cards = screen.getAllByTestId("terminal-address-hover-card");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.textContent).toContain("fix tests");
    expect(cards[0]!.textContent).toContain("main:site/3");
    expect(cards[0]!.textContent).toContain(ATTACH_ONLY_NOTE);
    // Fault detected (review of #4088): the card is portalled under document.body,
    // outside the terminal's replay exclusion, so its names and folders were recorded.
    expect(cards[0]!.closest(".ph-no-capture")).not.toBeNull();
    fire(screen.getByTestId("one-terminal"), TERMINAL_ADDRESS_LEAVE_EVENT, { address: "main:site/3", entry });
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.queryByTestId("terminal-address-hover-card")).toBeNull();
  });
});
