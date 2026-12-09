// @vitest-environment jsdom
// Outcome (Figma 88 Studio/Info tip `3386:236729`, less-text copy pass): long explanations move behind a
// small (i) that shows the text on hover or keyboard focus, or behind "Details ▸" that expands it inline.
// Faults detected: a tip only a mouse can reach, the explanation lost to screen readers, a disclosure that
// does not report its state or hides its content without a way back.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { InfoTip, InfoDisclosure } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => cleanup());

describe("InfoTip", () => {
  it("is a small labelled button whose explanation shows on keyboard focus", async () => {
    render(<InfoTip label="About Supervised">Matrix asks before it changes files.</InfoTip>);
    const trigger = screen.getByRole("button", { name: "About Supervised" });
    await act(async () => { trigger.focus(); });
    expect((await screen.findAllByText("Matrix asks before it changes files.")).length).toBeGreaterThan(0);
  });
});

describe("InfoDisclosure", () => {
  it("expands and collapses its details and reports the state", () => {
    render(<InfoDisclosure>Each computer keeps its own files.</InfoDisclosure>);
    const toggle = screen.getByRole("button", { name: /Details/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Each computer keeps its own files.")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Each computer keeps its own files.")).toBeVisible();
    fireEvent.click(toggle);
    expect(screen.queryByText("Each computer keeps its own files.")).toBeNull();
  });
});
