// @vitest-environment jsdom
// Outcome (requests/ws11-to-ws3-virtual-list-focusable.md, Team roster 15.1): a read-only list with no actionable
// rows can still be a Tab stop so the keyboard can scroll it, without changing existing lists.
// Faults detected: a read-only list unreachable by Tab, or every existing list gaining an extra Tab stop.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { VirtualList } from "@matrix-os/ui/studio";

afterEach(() => cleanup());

const row = (index: number, style: React.CSSProperties) => <div key={index} style={style}>Person {index}</div>;

describe("VirtualList focusable", () => {
  it("is a Tab stop when focusable, and not by default", () => {
    const { rerender } = render(<VirtualList count={3} rowHeight={28} renderRow={row} label="People" role="list" />);
    expect(screen.getByRole("list", { name: "People" })).toHaveAttribute("tabindex", "-1");
    rerender(<VirtualList count={3} rowHeight={28} renderRow={row} label="People" role="list" focusable />);
    expect(screen.getByRole("list", { name: "People" })).toHaveAttribute("tabindex", "0");
  });
});
