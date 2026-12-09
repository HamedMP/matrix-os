// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_TERMINAL_THEMES } from "@matrix-os/terminal-themes";
import { PaletteEditor, paletteDraft } from "../../packages/ui/src/terminal-appearance";

afterEach(cleanup);
const night = BUILTIN_TERMINAL_THEMES.find((theme) => theme.id === "matrix-night")!;

describe("PaletteEditor (19.3)", () => {
  it('editing a built-in creates "<name> (copy)"', () => {
    const onSave = vi.fn();
    render(<PaletteEditor theme={night} onSave={onSave} onCancel={() => undefined} />);
    fireEvent.change(screen.getByLabelText("Red"), { target: { value: "#FF0000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
    expect(onSave).toHaveBeenCalledWith({ kind: "create", draft: expect.objectContaining({ name: "Matrix Night (copy)", source: "user", palette: expect.objectContaining({ red: "#FF0000" }) }) });
  });

  it("a user theme saves in place", () => {
    const onSave = vi.fn();
    const mine = { ...night, id: "mine", name: "Mine", source: "user" as const };
    render(<PaletteEditor theme={mine} onSave={onSave} onCancel={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith({ kind: "update", id: "mine", draft: paletteDraft(mine) });
  });

  it('contrast label shows "passes" only with a computed ratio; < 3:1 warns', () => {
    render(<PaletteEditor theme={night} onSave={() => undefined} onCancel={() => undefined} />);
    expect(screen.getByRole("status").textContent).toMatch(/^Contrast \d+\.\d : 1 · passes$/);
    fireEvent.change(screen.getByLabelText("Foreground"), { target: { value: "#1A201C" } });
    expect(screen.getByRole("status").textContent).toMatch(/fails · Text may be hard to read/);
  });

  it("rejects non-#rrggbb input: the field is marked and nothing changes", () => {
    render(<PaletteEditor theme={night} onSave={() => undefined} onCancel={() => undefined} />);
    const field = screen.getByLabelText("Background") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "red" } });
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect((screen.getByLabelText("Background swatch") as HTMLInputElement).value).toBe(night.background.toLowerCase());
  });
});
