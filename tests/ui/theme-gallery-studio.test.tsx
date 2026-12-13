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
    { id: "dracula", name: "Dracula", source: "builtin", base: "dark", has: { chrome: true, terminal: true, editor: true }, status: "ok", preview: swatch, more: true },
    { id: "file:sunset", name: "Sunset", source: "file", base: "light", has: { chrome: true, terminal: false, editor: false }, status: "ok", preview: swatch },
    { id: "file:murky", name: "Murky", source: "file", base: "light", has: { chrome: false, terminal: false, editor: false }, status: "rejected", rejection: { reason: "contrast", pair: "chrome.foreground/background", ratio: 1.86 }, preview: swatch },
  ],
};
const active: ThemeActive = { themeId: "matrix", mode: "light", accent: null, revision: 3, fellBack: false };
afterEach(cleanup);

describe("ThemeGallery (3g.13)", () => {
  it("shows Studio and file themes without a legacy theme expander, and explains rejected files", () => {
    render(<ThemeGallery themes={themes} active={active} onApply={vi.fn()} />);
    expect(screen.getByLabelText("Theme: Matrix, applied")).toBeTruthy();
    expect(screen.getByLabelText("Theme: Sunset")).toBeTruthy();
    expect(screen.getByText("File")).toBeTruthy();
    expect(screen.queryByLabelText("Theme: Nord")).toBeNull();
    expect(screen.queryByRole("button", { name: /more themes/i })).toBeNull();
    expect(screen.getByLabelText("Rejected themes").textContent).toContain("chrome.foreground/background is 1.86:1, needs 4.5:1");
  });

  it("keeps the active older built-in selected without offering other older themes", () => {
    const onApply = vi.fn();
    const { rerender } = render(<ThemeGallery themes={themes} active={{ ...active, themeId: "nord" }} onApply={onApply} />);
    expect(screen.getByRole("button", { name: "Theme: Nord, applied" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Theme: Dracula" })).toBeNull();

    rerender(<ThemeGallery themes={themes} active={active} onApply={onApply} />);
    expect(screen.getByRole("button", { name: "Theme: Matrix, applied" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Theme: Nord" })).toBeNull();
  });

  it("applies a theme, a mode and an accent, and labels every swatch for screen readers", () => {
    const onApply = vi.fn();
    render(<ThemeGallery themes={themes} active={active} onApply={onApply} />);
    fireEvent.click(screen.getByLabelText("Theme: Paper"));
    fireEvent.click(screen.getByRole("radio", { name: "dark" }));
    fireEvent.click(screen.getByLabelText("Accent: blue"));
    expect(onApply.mock.calls).toEqual([[{ themeId: "paper" }], [{ mode: "dark" }], [{ accent: "#3b6fe0" }]]);
  });

  // Hamed 2026-12-13: the theme-default swatch was always green while his theme's accent was violet, and
  // there was no black. The default swatch shows the active theme's own accent; black is offered.
  it("renders the swatches in order, the first in the active theme's own accent, and restores the theme accent", () => {
    const onApply = vi.fn();
    const { rerender } = render(<ThemeGallery themes={themes} active={active} onApply={onApply} />);
    const swatches = screen.getAllByRole("button", { name: /^Accent:/ });
    expect(swatches.map((button) => button.style.backgroundColor)).toEqual([
      "rgb(37, 99, 235)", "rgb(59, 111, 224)", "rgb(138, 79, 216)", "rgb(217, 87, 59)",
      "rgb(217, 154, 30)", "rgb(31, 154, 168)", "rgb(91, 91, 91)", "rgb(23, 23, 23)",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Accent: black" }));
    expect(onApply).toHaveBeenLastCalledWith({ accent: "#171717" });
    expect(swatches[0]?.getAttribute("aria-label")).toBe("Accent: theme default, applied");
    expect(swatches[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(swatches[0]?.getAttribute("title")).toBe("Use theme accent");
    fireEvent.click(screen.getByRole("button", { name: "Accent: grey" }));
    expect(onApply).toHaveBeenLastCalledWith({ accent: "#5b5b5b" });
    rerender(<ThemeGallery themes={themes} active={{ ...active, mode: "dark", accent: "#5b5b5b" }} onApply={onApply} />);
    expect(screen.getByRole("button", { name: "Accent: grey, applied" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Accent: theme default" }));
    expect(onApply).toHaveBeenLastCalledWith({ accent: null });
  });

  // Fault: an unreadable custom accent is applied, or offline clicks silently do nothing.
  // Figma 3g.13: the swatch row ends in 'Custom…'; the hex field appears only after it.
  it("refuses a low-contrast custom accent and disables apply offline", () => {
    const onApply = vi.fn();
    const { rerender } = render(<ThemeGallery themes={themes} active={active} onApply={onApply} />);
    expect(screen.queryByLabelText("Custom accent")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Custom…" }));
    fireEvent.change(screen.getByLabelText("Custom accent"), { target: { value: "#eeeeee" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply accent" }));
    expect(screen.getByRole("alert").textContent).toMatch(/too faint/);
    expect(onApply).not.toHaveBeenCalled();
    rerender(<ThemeGallery themes={themes} active={active} offline onApply={onApply} />);
    expect(screen.getByText("Reconnect to change themes")).toBeTruthy();
    expect((screen.getByLabelText("Theme: Paper") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says where custom themes go and when an applied file is gone", () => {
    render(<ThemeGallery themes={{ items: themes.items.filter((t) => t.source === "builtin"), skipped: 0 }} active={{ ...active, fellBack: true }} onApply={vi.fn()} />);
    expect(screen.getByText("Drop theme JSON in ~/system/themes/.")).toBeTruthy();
    expect(screen.getByText("Your theme file is gone, so Matrix is showing.")).toBeTruthy();
  });

  // Figma 3g.13 (3050:12976) copy: Themes 'Palette generated from base, canvas, accent.'; Accent 'Overrides theme
  // accent for buttons and focus.'. Fault: copy drifting from the frame.
  it("uses Figma's section copy", () => {
    render(<ThemeGallery themes={themes} active={active} onApply={vi.fn()} />);
    expect(screen.getByText("Palette generated from base, canvas, accent.")).toBeTruthy();
    expect(screen.getByText("Overrides theme accent for buttons and focus.")).toBeTruthy();
  });

  it("checks custom accents", () => {
    expect(checkCustomAccent("2563EB", "#fafafa")).toEqual({ ok: true, hex: "#2563eb" });
    expect(checkCustomAccent("#2563eb", "#0d0c0c")).toMatchObject({ ok: true });
    expect(checkCustomAccent("#1a1a1a", "#0d0c0c")).toMatchObject({ ok: false });
    expect(checkCustomAccent("blue", "#fafafa")).toMatchObject({ ok: false });
  });
});
