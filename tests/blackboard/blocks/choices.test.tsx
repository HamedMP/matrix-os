// @vitest-environment jsdom
// Spec 2797 → Catalog → Inputs (switch, checkbox, radio, select), the
// controls of the Settings view ("Today's Matrix" → Settings). Faults caught:
// an unlabelled control, a control that does not start at its bound value or
// keeps a stale value after the binding changes, an off switch or an unset
// choice drawn as the block's empty state, a change event with the wrong value.
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function view(node: ViewNode, data: Record<string, unknown>, onEvent: (event: string, payload: unknown) => void) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  return <BlockView definition={definition} node={node} data={data} status="ready" width={480} onEvent={onEvent} />;
}

function show(node: ViewNode, data: Record<string, unknown> = {}) {
  const onEvent = vi.fn();
  const result = render(view(node, data, onEvent));
  return { ...result, onEvent, rerenderWith: (next: Record<string, unknown>) => result.rerender(view(node, next, onEvent)) };
}

const CURRENCIES = { label: "Currency", options: [{ value: "EUR", label: "EUR · Euro" }, { value: "USD", label: "USD · Dollar" }, { value: "GBP", label: "GBP · Pound" }] };

describe("switch", () => {
  it("is a labelled switch that starts at its bound value and emits the new one", () => {
    const { onEvent } = show({ id: "n_brief", type: "switch", props: { label: "Morning brief" } }, { value: false });
    const control = screen.getByRole("switch", { name: "Morning brief" });
    expect(control.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(control);
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(onEvent).toHaveBeenCalledWith("change", { value: true });
  });

  it("starts again when the binding changes", () => {
    const { rerenderWith } = show({ id: "n_brief", type: "switch", props: { label: "Morning brief" } }, { value: false });
    fireEvent.click(screen.getByRole("switch"));
    rerenderWith({ value: false });
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    rerenderWith({ value: true });
    rerenderWith({ value: false });
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  });
});

describe("checkbox", () => {
  it("is a real labelled checkbox with a 44 px row", () => {
    const { onEvent } = show({ id: "n_receipts", type: "checkbox", props: { label: "Include receipts" } }, { value: true });
    const box = screen.getByRole("checkbox", { name: "Include receipts" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect((box.closest("label") as HTMLElement).style.minHeight).toBe("44px");
    fireEvent.click(box);
    expect(onEvent).toHaveBeenCalledWith("change", { value: false });
  });
});

describe("radio", () => {
  it("groups real radios under its label and emits the chosen value", () => {
    const { onEvent } = show({ id: "n_often", type: "radio", props: { label: "How often", options: [{ value: "month", label: "Every month" }, { value: "week", label: "Every week" }] } }, { value: "month" });
    const group = screen.getByRole("radiogroup", { name: "How often" });
    expect(group).toBeTruthy();
    expect((screen.getByRole("radio", { name: "Every month" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Every week" }));
    expect(onEvent).toHaveBeenCalledWith("change", { value: "week" });
    expect((screen.getByRole("radio", { name: "Every week" }) as HTMLInputElement).checked).toBe(true);
  });
});

describe("select", () => {
  it("is a labelled select over its options that emits the chosen value", () => {
    const { onEvent } = show({ id: "n_cur", type: "select", props: CURRENCIES }, { value: "EUR" });
    const select = screen.getByRole("combobox", { name: "Currency" }) as HTMLSelectElement;
    expect(select.value).toBe("EUR");
    expect([...select.options].map((option) => option.textContent)).toEqual(["EUR · Euro", "USD · Dollar", "GBP · Pound"]);
    fireEvent.change(select, { target: { value: "GBP" } });
    expect(onEvent).toHaveBeenCalledWith("change", { value: "GBP" });
  });

  it("shows a placeholder when the bound value is not one of the options", () => {
    show({ id: "n_cur", type: "select", props: CURRENCIES }, { value: "JPY" });
    const select = screen.getByRole("combobox", { name: "Currency" }) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.options[0]!.textContent).toBe("Choose");
  });
});

describe("unset values are settings, not empty blocks", () => {
  it.each([
    ["switch", { value: false }],
    ["checkbox", { value: false }],
    ["radio", { value: "" }],
    ["select", { value: "" }],
  ] as const)("%s draws its control for an off or unset value", (type, data) => {
    const props = type === "radio" || type === "select" ? CURRENCIES : { label: "Setting" };
    const { container } = show({ id: "n_set", type, props }, data);
    expect(container.querySelector("[data-block-state]")?.getAttribute("data-block-state")).toBe("ready");
  });
});
