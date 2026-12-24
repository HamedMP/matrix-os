// @vitest-environment jsdom
// Spec 2797 → blocks use real controls (button, a, input with a label), 44 px
// targets, and emit only their manifest events. Chat text is data, never
// markup. Faults caught: unlabelled inputs, a control that emits an
// undeclared event, a message that renders injected HTML.
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, data: Record<string, unknown> = {}) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  render(<BlockView definition={definition} node={node} data={data} status="ready" width={375} onEvent={onEvent} />);
  return { onEvent, manifest: definition.manifest };
}

function targetHeight(element: HTMLElement): number {
  return Number.parseInt(element.style.minHeight, 10);
}

describe("inputs", () => {
  it("button is a real button that emits press", () => {
    const { onEvent, manifest } = show({ id: "n_b", type: "button", props: { label: "New note" } });
    const button = screen.getByRole("button", { name: "New note" });
    expect(targetHeight(button)).toBeGreaterThanOrEqual(44);
    fireEvent.click(button);
    expect(onEvent).toHaveBeenCalledWith("press", {});
    expect(Object.keys(manifest.events)).toEqual(["press"]);
  });

  it("chip reports its pressed state", () => {
    const { onEvent } = show({ id: "n_c", type: "chip", props: { label: "Food", selected: true } });
    const chip = screen.getByRole("button", { name: "Food" });
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(chip);
    expect(onEvent).toHaveBeenCalledWith("press", { selected: false });
  });

  it("input.text is labelled and emits its value on change", () => {
    const { onEvent } = show({ id: "n_i", type: "input.text", props: { label: "Search notes" } });
    const input = screen.getByLabelText("Search notes");
    expect(targetHeight(input as HTMLElement)).toBeGreaterThanOrEqual(44);
    fireEvent.change(input, { target: { value: "milk" } });
    expect(onEvent).toHaveBeenCalledWith("change", { value: "milk" });
  });

  it("form labels every field and submits their values", () => {
    const { onEvent } = show({
      id: "n_f",
      type: "form",
      props: { fields: [{ name: "title", label: "Title" }, { name: "amount", label: "Amount", kind: "number" }], submitLabel: "Add" },
    });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Lunch" } });
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onEvent).toHaveBeenCalledWith("submit", { values: { title: "Lunch", amount: 12 } });
  });

  it("form refuses an empty required field instead of submitting", () => {
    const { onEvent } = show({ id: "n_f", type: "form", props: { fields: [{ name: "title", label: "Title", required: true }] } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onEvent).not.toHaveBeenCalled();
  });
});

describe("chat and agents", () => {
  it("renders message text as text, never as markup", () => {
    show({ id: "n_m", type: "chat.message" }, { message: { role: "assistant", author: "Matrix", text: "<img src=x onerror=alert(1)>hi" } });
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(/onerror/)).toBeTruthy();
  });

  it("thread lists messages in order", () => {
    show({ id: "n_t", type: "chat.thread" }, { messages: [{ id: "1", role: "user", text: "first" }, { id: "2", role: "assistant", text: "second" }] });
    const items = screen.getAllByRole("article").map((article) => article.textContent);
    expect(items[0]).toContain("first");
    expect(items[1]).toContain("second");
  });

  it("suggestions are buttons that emit the chosen text", () => {
    const { onEvent } = show({ id: "n_s", type: "chat.suggestions" }, { suggestions: [{ text: "Track my spending" }, { text: "Plan my week" }] });
    fireEvent.click(screen.getByRole("button", { name: "Plan my week" }));
    expect(onEvent).toHaveBeenCalledWith("pick", { text: "Plan my week" });
  });

  it("agent.card shows the status from theme tokens", () => {
    show({ id: "n_a", type: "agent.card" }, { agent: { name: "Reviewer", status: "needs-you", provider: "Claude", computer: "Main" } });
    expect(screen.getByText("Reviewer")).toBeTruthy();
    expect(document.body.innerHTML).toContain("var(--status-needs-you)");
  });

  it("app.tile falls back to an initial when its icon fails, and retries for a new app", () => {
    const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === "app.tile")!;
    const node = { id: "n_app", type: "app.tile" };
    const { rerender } = render(<BlockView definition={definition} node={node} data={{ app: { slug: "notes", name: "Notes" } }} status="ready" width={375} onEvent={() => undefined} />);
    fireEvent.error(document.querySelector("img")!);
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByRole("button", { name: "Open Notes" }).textContent).toContain("N");
    rerender(<BlockView definition={definition} node={node} data={{ app: { slug: "tasks", name: "Tasks" } }} status="ready" width={375} onEvent={() => undefined} />);
    expect(document.querySelector("img")?.getAttribute("src")).toBe("/icons/tasks.png");
  });

  it("app.tile opens its app and only loads shipped icon paths", () => {
    const { onEvent } = show({ id: "n_app", type: "app.tile" }, { app: { slug: "notes", name: "Notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Open Notes" }));
    expect(onEvent).toHaveBeenCalledWith("open", { slug: "notes" });
    expect(document.querySelector("img")?.getAttribute("src")).toBe("/icons/notes.png");
    cleanup();
    show({ id: "n_bad", type: "app.tile" }, { app: { slug: "../../etc/passwd", name: "Bad" } });
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("charts", () => {
  it.each(["chart.line", "chart.area", "chart.bar", "chart.spark"])("%s draws an accessible image with a text summary", (type) => {
    show({ id: "n_ch", type, props: { label: "Spend" } }, { rows: [{ date: "2026-12-01", value: 4 }, { date: "2026-12-02", value: 9 }, { date: "2026-12-03", value: 6 }] });
    const image = screen.getByRole("img");
    expect(image.getAttribute("aria-label")).toMatch(/3 points/);
    expect(document.body.innerHTML).not.toMatch(/#[0-9a-f]{6}/i);
  });

  it("donut and rank label every part", () => {
    show({ id: "n_d", type: "chart.donut", props: { label: "category", value: "amount" } }, { rows: [{ category: "Food", amount: 10 }, { category: "Home", amount: 30 }] });
    expect(screen.getByText("Food")).toBeTruthy();
    expect(screen.getByText("Home")).toBeTruthy();
    cleanup();
    show({ id: "n_r", type: "chart.rank", props: { label: "category", value: "amount" } }, { rows: [{ category: "Food", amount: 10 }, { category: "Home", amount: 30 }] });
    const items = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(items[0]).toContain("Home");
  });
});
