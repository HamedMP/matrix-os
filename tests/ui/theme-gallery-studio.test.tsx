// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThemeActive, ThemeList } from "@matrix-os/contracts/theme-file";
import { ThemeGallery, checkCustomAccent } from "../../packages/ui/src/theme-gallery";

const swatch = { background: "#ffffff", foreground: "#111111", card: "#f5f5f5", accent: "#2563eb" };
const themes: ThemeList = {
  skipped: 0,
  items: [
    { id: "matrix", name: "Matrix", source: "builtin", base: "light", has: { chrome: true, terminal: true, editor: true }, status: "ok", preview: swatch },
    { id: "paper", name: "Paper", source: "builtin", base: "light", has: { chrome: true, terminal: true, editor: true }, status: "ok", preview: swatch },
    { id: "nord", name: "Nord", source: "builtin", base: "dark", has: { chrome: true, terminal: true, editor: true }, status: "ok", preview: swatch, more: true },
    { id: "file:sunset", name: "Sunset", source: "file", base: "light", has: { chrome: true, terminal: false, editor: false }, status: "ok", preview: swatch },
    { id: "file:murky", name: "Murky", source: "file", base: "light", has: { chrome: false, terminal: false, editor: false }, status: "rejected", rejection: { reason: "contrast", pair: "chrome.foreground/background", ratio: 1.86 }, preview: swatch },
  ],
};
const active: ThemeActive = { themeId: "matrix", mode: "light", accent: null, revision: 3, fellBack: false };
afterEach(cleanup);

describe("ThemeGallery (3g.13)", () => {
  it("shows Studio themes and files first, older ones behind More themes, and a rejected file with its pair and ratio", () => {
    render(<ThemeGallery themes={themes} active={active} onApply={vi.fn()} />);
    expect(screen.getByLabelText("Theme: Matrix, applied")).toBeTruthy();
    expect(screen.getByLabelText("Theme: Sunset")).toBeTruthy();
    expect(screen.getByText("File")).toBeTruthy();
    expect(screen.queryByLabelText("Theme: Nord")).toBeNull();
    fireEvent.click(screen.getByText("More themes (1)"));
    expect(screen.getByLabelText("Theme: Nord")).toBeTruthy();
    expect(screen.getByLabelText("Rejected themes").textContent).toContain("chrome.foreground/background is 1.86:1, needs 4.5:1");
  });

  it("applies a theme, a mode and an accent, and labels every swatch for screen readers", () => {
    const onApply = vi.fn();
    render(<ThemeGallery themes={themes} active={active} onApply={onApply} />);
    fireEvent.click(screen.getByLabelText("Theme: Paper"));
    fireEvent.click(screen.getByRole("radio", { name: "dark" }));
    fireEvent.click(screen.getByLabelText("Accent: blue"));
    expect(onApply.mock.calls).toEqual([[{ themeId: "paper" }], [{ mode: "dark" }], [{ accent: "#2563eb" }]]);
  });

  // Fault: an unreadable custom accent is applied, or offline clicks silently do nothing.
  it("refuses a low-contrast custom accent and disables apply offline", () => {
    const onApply = vi.fn();
    const { rerender } = render(<ThemeGallery themes={themes} active={active} onApply={onApply} />);
    fireEvent.change(screen.getByLabelText("Custom accent"), { target: { value: "#eeeeee" } });
    fireEvent.click(screen.getByText("Custom…"));
    expect(screen.getByRole("alert").textContent).toMatch(/too faint/);
    expect(onApply).not.toHaveBeenCalled();
    rerender(<ThemeGallery themes={themes} active={active} offline onApply={onApply} />);
    expect(screen.getByText("Reconnect to change themes")).toBeTruthy();
    expect((screen.getByLabelText("Theme: Paper") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says when there are no custom themes and when an applied file is gone", () => {
    render(<ThemeGallery themes={{ items: themes.items.filter((t) => t.source === "builtin"), skipped: 0 }} active={{ ...active, fellBack: true }} onApply={vi.fn()} />);
    expect(screen.getByText("No custom themes · Drop a JSON into ~/system/themes")).toBeTruthy();
    expect(screen.getByText("Your theme file is gone, so Matrix is showing.")).toBeTruthy();
  });

  it("checks custom accents", () => {
    expect(checkCustomAccent("2563EB", "#fafafa")).toEqual({ ok: true, hex: "#2563eb" });
    expect(checkCustomAccent("#2563eb", "#0d0c0c")).toMatchObject({ ok: true });
    expect(checkCustomAccent("#1a1a1a", "#0d0c0c")).toMatchObject({ ok: false });
    expect(checkCustomAccent("blue", "#fafafa")).toMatchObject({ ok: false });
  });
});
