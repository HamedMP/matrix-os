// @vitest-environment jsdom
// Spec 2797 → Catalog (Data): progress, list.rich, board, gallery, note and
// avatar.stack. Faults caught: a progress bar that overflows or invents a
// figure, a board that drops rows or hard-codes counts, a gallery that loads
// an off-origin image, a note that renders markup, an avatar stack that hides
// how many people there are.
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

describe("progress", () => {
  it("draws each row as a progressbar with its share of the maximum", () => {
    show({ id: "n_p", type: "progress" }, { rows: [{ label: "Groceries budget", value: 324, max: 450 }, { label: "Reading goal", value: 9, max: 20 }] });
    const bars = screen.getAllByRole("progressbar");
    expect(bars.map((bar) => bar.getAttribute("aria-valuenow"))).toEqual(["72", "45"]);
    expect(screen.getByText("72%")).toBeTruthy();
    expect(bars[0]!.getAttribute("aria-label")).toBe("Groceries budget");
  });

  it("clamps an overrun to a full bar and skips rows without a maximum", () => {
    const { container } = show({ id: "n_p", type: "progress" }, { rows: [{ label: "Eating out", value: 188, max: 150 }, { label: "No goal", value: 3 }] });
    const bars = screen.getAllByRole("progressbar");
    expect(bars).toHaveLength(1);
    expect(bars[0]!.getAttribute("aria-valuenow")).toBe("100");
    expect(container.innerHTML).not.toContain("125%;");
  });

  it("shows the value with a format instead of a percent when asked", () => {
    show({ id: "n_p", type: "progress", props: { format: "currency:EUR" } }, { rows: [{ label: "Savings", value: 620, max: 800 }] });
    expect(screen.getByText("€620.00")).toBeTruthy();
  });
});

describe("list", () => {
  it("falls back to a row's name or title when its main field is missing, instead of blank rows", () => {
    // Apps have a name, not a title: the default main field must not leave every row empty.
    show({ id: "n_apps", type: "list" }, { rows: [{ slug: "notes", name: "Notes" }, { id: "t1", title: "Pay rent" }] });
    expect(screen.getByText("Notes")).toBeTruthy();
    expect(screen.getByText("Pay rent")).toBeTruthy();
  });
});

describe("list.rich", () => {
  it("shows an initial avatar, two lines and a detail, and opens rows", () => {
    const { onEvent } = show(
      { id: "n_lr", type: "list.rich", props: { primary: "name", secondary: "summary", meta: "at" }, actions: { rowSelect: { op: "view.open" } } },
      { rows: [{ id: "a", name: "Ana", summary: "sent the demo script", at: "9m" }] },
    );
    const row = screen.getByRole("button", { name: /Ana/ });
    expect(row.textContent).toContain("A");
    expect(row.textContent).toContain("sent the demo script");
    expect(Number.parseInt(row.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    fireEvent.click(row);
    expect(onEvent).toHaveBeenCalledWith("rowSelect", { row: expect.objectContaining({ id: "a" }) });
  });
});

describe("board", () => {
  const rows = [
    { id: "1", title: "Import from a link", owner: "Builder", status: "todo" },
    { id: "2", title: "Units setting", owner: "you", status: "todo" },
    { id: "3", title: "Recipe search", owner: "Builder", status: "doing" },
    { id: "4", title: "Shopping list", owner: "Reviewer", status: "done" },
  ];

  it("groups rows into the named columns and counts them from data", () => {
    show(
      { id: "n_bd", type: "board", props: { column: "status", subtitle: "owner", columns: [{ value: "todo", label: "To do" }, { value: "doing", label: "Doing" }, { value: "done", label: "Done" }] } },
      { rows },
    );
    const columns = screen.getAllByRole("list");
    expect(columns).toHaveLength(3);
    expect(within(columns[0]!).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("heading", { name: /To do/ }).textContent).toContain("2");
    expect(screen.getByRole("heading", { name: /Doing/ }).textContent).toContain("1");
  });

  it("derives columns from the data when none are named, and emits cardSelect", () => {
    const { onEvent } = show({ id: "n_bd", type: "board", actions: { cardSelect: { op: "view.open" } } }, { rows });
    expect(screen.getAllByRole("list")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Recipe search" }));
    expect(onEvent).toHaveBeenCalledWith("cardSelect", { row: expect.objectContaining({ id: "3" }) });
  });
});

describe("gallery", () => {
  it("loads same-origin images only and tints the rest", () => {
    show(
      { id: "n_g", type: "gallery", props: { caption: "time" } },
      { rows: [{ id: "1", title: "Lemon pasta", image: "/files/recipes/lemon.jpg", time: "20 min" }, { id: "2", title: "Miso soup", image: "https://tracker.example/pixel.gif" }, { id: "3", title: "Shakshuka", image: "//evil.example/x.png" }] },
    );
    const images = [...document.querySelectorAll("img")].map((image) => image.getAttribute("src"));
    expect(images).toEqual(["/files/recipes/lemon.jpg"]);
    expect(screen.getByText("Miso soup")).toBeTruthy();
    expect(screen.getByText("20 min")).toBeTruthy();
  });

  it("falls back to a tint when an image fails", () => {
    show({ id: "n_g", type: "gallery" }, { rows: [{ id: "1", title: "Lemon pasta", image: "/files/a.jpg" }] });
    fireEvent.error(document.querySelector("img")!);
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("Lemon pasta")).toBeTruthy();
  });
});

describe("note", () => {
  it("renders text as text, marks mentions and lists tags", () => {
    show({ id: "n_n", type: "note", props: { label: "note" } }, { text: "Ship it <b>now</b>. Ask @Ana about the demo.", tags: ["work", "this week"] });
    expect(document.querySelector("b")).toBeNull();
    expect(screen.getByText("@Ana").style.color).toBe("var(--ac)");
    expect(screen.getByText("this week")).toBeTruthy();
    expect(screen.getByRole("note")).toBeTruthy();
  });
});

describe("avatar.stack", () => {
  it("shows up to max people and counts the rest from data", () => {
    show({ id: "n_av", type: "avatar.stack", props: { max: 3, label: "editing now" } }, { people: [{ name: "Ana" }, { name: "Leo" }, { name: "Mira" }, { name: "Sam" }, { name: "Kai" }] });
    const group = screen.getByRole("group");
    expect(group.getAttribute("aria-label")).toBe("editing now: Ana, Leo, Mira and 2 more");
    expect(group.textContent).toContain("+2");
    expect(group.textContent).toContain("editing now");
  });
});
