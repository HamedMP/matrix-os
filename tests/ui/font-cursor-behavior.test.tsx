// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { FontCursorBehavior } from "../../packages/ui/src/terminal-appearance";

afterEach(cleanup);
// Radix Select needs these in jsdom.
Element.prototype.scrollIntoView = vi.fn();
Element.prototype.hasPointerCapture = vi.fn(() => false);
Element.prototype.setPointerCapture = vi.fn();
Element.prototype.releasePointerCapture = vi.fn();

describe("FontCursorBehavior (19.2)", () => {
  it("shows the 19.2 defaults", () => {
    render(<FontCursorBehavior appearance={DEFAULT_TERMINAL_APPEARANCE} onChange={() => undefined} />);
    expect(screen.getByRole("combobox", { name: "Font family" }).textContent).toBe("Geist Mono");
    expect((screen.getByLabelText("Font size") as HTMLInputElement).value).toBe("13");
    expect((screen.getByLabelText("Line height") as HTMLInputElement).value).toBe("1.35");
    expect(screen.getByRole("radio", { name: "Bar" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Visual flash" }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByLabelText("Scrollback lines") as HTMLInputElement).value).toBe("10000");
    expect(screen.getByRole("switch", { name: "Option as Meta" }).getAttribute("aria-checked")).toBe("true");
  });

  it("sends valid changes and holds back out-of-range or unsafe values", () => {
    const onChange = vi.fn();
    render(<FontCursorBehavior appearance={DEFAULT_TERMINAL_APPEARANCE} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Font size"), { target: { value: "16" } });
    expect(onChange).toHaveBeenLastCalledWith({ font: { size: 16 } });
    onChange.mockClear();
    fireEvent.change(screen.getByLabelText("Font size"), { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("Scrollback lines"), { target: { value: "500" } });
    fireEvent.change(screen.getByLabelText("Other font family"), { target: { value: "x;}<b>" } });
    fireEvent.blur(screen.getByLabelText("Other font family"));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Underline" }));
    expect(onChange).toHaveBeenLastCalledWith({ cursor: { style: "underline" } });
    fireEvent.click(screen.getByRole("switch", { name: "Option as Meta" }));
    expect(onChange).toHaveBeenLastCalledWith({ optionAsMeta: false });
  });

  it("uses the shared Select and Switch controls", async () => {
    const onChange = vi.fn();
    render(<FontCursorBehavior appearance={DEFAULT_TERMINAL_APPEARANCE} onChange={onChange} />);
    expect(screen.getByRole("combobox", { name: "Font family" }).getAttribute("data-slot")).toBe("select-trigger");
    expect(screen.getByRole("switch", { name: "Ligatures" }).getAttribute("data-slot")).toBe("switch");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Font family" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Fira Code" }));
    expect(onChange).toHaveBeenLastCalledWith({ font: { family: "Fira Code" } });
  });

  it("free-text font family is sent when valid", () => {
    const onChange = vi.fn();
    render(<FontCursorBehavior appearance={DEFAULT_TERMINAL_APPEARANCE} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Other font family"), { target: { value: "Iosevka Term" } });
    fireEvent.blur(screen.getByLabelText("Other font family"));
    expect(onChange).toHaveBeenLastCalledWith({ font: { family: "Iosevka Term" } });
  });
});

describe("FontCursorBehavior editing", () => {
  // Applies every change, like the appearance hook does, so the fields re-render from the saved look.
  function Live(props: { initial?: typeof DEFAULT_TERMINAL_APPEARANCE; onChange?: (patch: unknown) => void }) {
    const [appearance, setAppearance] = React.useState(props.initial ?? DEFAULT_TERMINAL_APPEARANCE);
    return (
      <FontCursorBehavior
        appearance={appearance}
        onChange={(patch) => {
          props.onChange?.(patch);
          setAppearance((current) => ({ ...current, ...patch, font: { ...current.font, ...patch.font }, cursor: { ...current.cursor, ...patch.cursor } }));
        }}
      />
    );
  }

  it("number fields keep a partly typed value until it is complete", () => {
    const onChange = vi.fn();
    render(<Live onChange={onChange} />);
    const size = screen.getByLabelText("Font size") as HTMLInputElement;
    fireEvent.change(size, { target: { value: "2" } });
    expect(size.value).toBe("2");
    fireEvent.change(size, { target: { value: "20" } });
    expect(onChange).toHaveBeenLastCalledWith({ font: { size: 20 } });
    const scrollback = screen.getByLabelText("Scrollback lines") as HTMLInputElement;
    fireEvent.change(scrollback, { target: { value: "" } });
    expect(scrollback.value).toBe("");
    fireEvent.change(scrollback, { target: { value: "20000" } });
    expect(onChange).toHaveBeenLastCalledWith({ scrollbackLines: 20000 });
    // An unfinished value is dropped when editing ends; the saved one shows again.
    fireEvent.change(size, { target: { value: "4" } });
    fireEvent.blur(size);
    expect(size.value).toBe("20");
    expect(onChange).not.toHaveBeenCalledWith({ font: { size: 4 } });
  });

  it("choosing a listed font does not bring an earlier custom font back", async () => {
    const onChange = vi.fn();
    render(<Live initial={{ ...DEFAULT_TERMINAL_APPEARANCE, font: { ...DEFAULT_TERMINAL_APPEARANCE.font, family: "Iosevka Term" } }} onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Font family" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Fira Code" }));
    expect(onChange).toHaveBeenLastCalledWith({ font: { family: "Fira Code" } });
    const other = screen.getByLabelText("Other font family") as HTMLInputElement;
    expect(other.value).toBe("");
    fireEvent.focus(other);
    fireEvent.blur(other);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("combobox", { name: "Font family" }).textContent).toBe("Fira Code");
  });

  it("leaving the custom font field without an edit saves nothing", () => {
    const onChange = vi.fn();
    render(<Live initial={{ ...DEFAULT_TERMINAL_APPEARANCE, font: { ...DEFAULT_TERMINAL_APPEARANCE.font, family: "Iosevka Term" } }} onChange={onChange} />);
    const other = screen.getByLabelText("Other font family") as HTMLInputElement;
    expect(other.value).toBe("Iosevka Term");
    fireEvent.focus(other);
    fireEvent.blur(other);
    expect(onChange).not.toHaveBeenCalled();
  });
});
