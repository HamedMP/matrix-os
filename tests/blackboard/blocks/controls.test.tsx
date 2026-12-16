// @vitest-environment jsdom
// Spec 2797 → Catalog (Inputs): color, stepper, input.area, search, slider and
// date. Blocks use real labelled controls with 44 px targets and emit only
// their manifest events. Faults caught: an unlabelled control, a colour input
// that emits a raw colour instead of a theme token, a stepper that leaves its
// bounds, a slider that ignores its bound value, a date picker on the wrong day.
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, data: Record<string, unknown> = {}) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  const view = render(<BlockView definition={definition} node={node} data={data} status="ready" width={375} onEvent={onEvent} />);
  return { onEvent, manifest: definition.manifest, ...view };
}

function targetHeight(element: HTMLElement): number {
  return Number.parseInt(element.style.minHeight || element.style.height, 10);
}

describe("color", () => {
  it("offers the six theme colours as radios and emits the token name", () => {
    const { onEvent, manifest } = show({ id: "n_co", type: "color", props: { label: "Space colour", selected: "c2" } });
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(6);
    expect(screen.getByRole("radiogroup", { name: "Space colour" })).toBeTruthy();
    expect(radios[1]!.getAttribute("aria-checked")).toBe("true");
    for (const radio of radios) expect(targetHeight(radio)).toBeGreaterThanOrEqual(44);
    fireEvent.click(radios[3]!);
    expect(onEvent).toHaveBeenCalledWith("change", { color: "c4" });
    expect(radios[3]!.getAttribute("aria-checked")).toBe("true");
    expect(Object.keys(manifest.events)).toEqual(["change"]);
  });
});

describe("stepper", () => {
  it("starts from the bound value, steps within its bounds and emits each value", () => {
    const { onEvent } = show({ id: "n_sp", type: "stepper", props: { label: "Servings", min: 1, max: 3 } }, { value: 2 });
    const value = screen.getByRole("spinbutton", { name: "Servings" });
    expect(value.getAttribute("aria-valuenow")).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "Increase Servings" }));
    fireEvent.click(screen.getByRole("button", { name: "Increase Servings" }));
    expect(value.getAttribute("aria-valuenow")).toBe("3");
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith("change", { value: 3 });
    fireEvent.keyDown(value, { key: "ArrowDown" });
    expect(onEvent).toHaveBeenLastCalledWith("change", { value: 2 });
    expect(targetHeight(screen.getByRole("button", { name: "Decrease Servings" }))).toBeGreaterThanOrEqual(44);
  });
});

describe("input.area", () => {
  it("is a labelled multi-line field that emits its value", () => {
    const { onEvent } = show({ id: "n_ia", type: "input.area", props: { label: "Note" } });
    const field = screen.getByLabelText("Note");
    expect(field.tagName).toBe("TEXTAREA");
    fireEvent.change(field, { target: { value: "milk\neggs" } });
    expect(onEvent).toHaveBeenCalledWith("change", { value: "milk\neggs" });
  });
});

describe("search", () => {
  it("is a labelled searchbox that emits changes and submits on Enter", () => {
    const { onEvent } = show({ id: "n_se", type: "search", props: { label: "Search recipes" } });
    const box = screen.getByRole("searchbox", { name: "Search recipes" });
    expect(targetHeight(box)).toBeGreaterThanOrEqual(44);
    fireEvent.change(box, { target: { value: "pasta" } });
    expect(onEvent).toHaveBeenCalledWith("change", { value: "pasta" });
    fireEvent.submit(box.closest("form")!);
    expect(onEvent).toHaveBeenCalledWith("submit", { value: "pasta" });
  });
});

describe("slider", () => {
  it("is a labelled range that starts from the bound value and shows it formatted", () => {
    const { onEvent } = show({ id: "n_sl", type: "slider", props: { label: "Budget", min: 0, max: 1000, step: 10, format: "currency:EUR" } }, { value: 450 });
    const range = screen.getByRole("slider", { name: "Budget" }) as HTMLInputElement;
    expect(range.value).toBe("450");
    expect(screen.getByText("€450.00")).toBeTruthy();
    fireEvent.change(range, { target: { value: "500" } });
    expect(onEvent).toHaveBeenCalledWith("change", { value: 500 });
    expect(screen.getByText("€500.00")).toBeTruthy();
  });
});

describe("date", () => {
  it("opens on the bound day, marks it chosen and emits the picked day", () => {
    const { onEvent } = show({ id: "n_da", type: "date", props: { label: "Due" } }, { value: "2026-12-15" });
    expect(screen.getByRole("heading", { name: "December 2026" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "December 15, 2026" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "December 18, 2026" }));
    expect(onEvent).toHaveBeenCalledWith("change", { date: "2026-12-18" });
    expect(screen.getByRole("button", { name: "December 18, 2026" }).getAttribute("aria-pressed")).toBe("true");
  });
});
