// @vitest-environment jsdom
// Spec 2797 → "Rules every block follows": each block draws loading, empty,
// error and too-small states itself, works at phone width in every theme, uses
// real labelled controls and 44 px touch targets. Faults caught: a block that
// crashes or shows nothing without data, an unlabelled control, a theme that
// leaves a block unstyled.
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BLACKBOARD_PRESETS } from "@matrix-os/brand/themes/blackboard/index";
import { BlockThemeProvider, BlockView, BUILT_IN_BLOCKS, type BlockStatus } from "../../../packages/blocks/src/index";

afterEach(cleanup);

const PHONE = 375;
const DATA_BLOCKS = BUILT_IN_BLOCKS.filter((block) => Object.keys(block.manifest.binds).length > 0);
const STATES: BlockStatus[] = ["loading", "empty", "error"];

const SAMPLE: Record<string, Record<string, unknown>> = {
  stat: { value: 1280 },
  "stat.trend": { value: 30, series: [{ date: "2026-12-01", value: 24 }, { date: "2026-12-03", value: 6 }] },
  list: { rows: [{ id: "a", title: "Ship blocks", subtitle: "Today" }] },
  table: { rows: [{ id: "a", merchant: "Cafe", amount: 4 }] },
  feed: { rows: [{ id: "a", title: "Deploy finished", body: "All green", at: "2026-12-03T10:00:00Z" }] },
  keyvalue: { record: { plan: "Pro", seats: 3 } },
  badge: { status: "needs-you" },
  text: { text: "Hello" },
};

const PROPS: Record<string, Record<string, unknown>> = {
  list: { primary: "title", secondary: "subtitle" },
  table: { columns: [{ field: "merchant", label: "Merchant" }, { field: "amount", label: "Amount", align: "end" }] },
  feed: { title: "title", body: "body", time: "at" },
  keyvalue: { fields: [{ field: "plan", label: "Plan" }, { field: "seats", label: "Seats" }] },
  stat: { label: "Revenue" },
  "stat.trend": { label: "Spent" },
};

function renderBlock(type: string, status: BlockStatus, options: { width?: number; preset?: (typeof BLACKBOARD_PRESETS)[number]; onEvent?: (event: string, payload: unknown) => void; interactive?: boolean } = {}) {
  const block = BUILT_IN_BLOCKS.find((candidate) => candidate.manifest.type === type)!;
  return render(
    <BlockThemeProvider theme={{ preset: options.preset ?? "night" }}>
      <BlockView
        definition={block}
        node={{ id: "n_test", type, props: PROPS[type] ?? {}, actions: options.interactive ? { rowSelect: { op: "view.open" } } : undefined }}
        data={SAMPLE[type] ?? {}}
        status={status}
        width={options.width ?? PHONE}
        onEvent={options.onEvent ?? (() => undefined)}
      />
    </BlockThemeProvider>,
  );
}

describe("shared block states", () => {
  for (const preset of BLACKBOARD_PRESETS) {
    for (const block of DATA_BLOCKS) {
      it.each(STATES)(`${block.manifest.type} draws %s in ${preset} at phone width`, (status) => {
        const { container } = renderBlock(block.manifest.type, status, { preset });
        const frame = container.querySelector("[data-block-state]");
        expect(frame?.getAttribute("data-block-state")).toBe(status);
        if (status === "loading") expect(frame?.getAttribute("aria-busy")).toBe("true");
        if (status === "empty") expect(container.textContent).toContain(block.manifest.empty);
        if (status === "error") expect(screen.getByRole("alert").textContent).toMatch(/could not load/i);
      });
    }
  }

  it.each(DATA_BLOCKS.map((block) => block.manifest.type))("%s shows a too-small state below its minimum width", (type) => {
    const { container } = renderBlock(type, "ready", { width: 20 });
    expect(container.querySelector("[data-block-state]")?.getAttribute("data-block-state")).toBe("too-small");
  });

  it("treats a ready block whose bound data is empty as empty", () => {
    const block = BUILT_IN_BLOCKS.find((candidate) => candidate.manifest.type === "table")!;
    const { container } = render(
      <BlockView definition={block} node={{ id: "n_t", type: "table" }} data={{ rows: [] }} status="ready" width={PHONE} onEvent={() => undefined} />,
    );
    expect(container.querySelector("[data-block-state]")?.getAttribute("data-block-state")).toBe("empty");
  });
});

describe("ready blocks", () => {
  it.each(BUILT_IN_BLOCKS.map((block) => block.manifest.type))("%s renders with its accessible role in every theme", (type) => {
    const block = BUILT_IN_BLOCKS.find((candidate) => candidate.manifest.type === type)!;
    for (const preset of BLACKBOARD_PRESETS) {
      const { container, unmount } = renderBlock(type, "ready", { preset });
      expect(within(container).queryAllByRole(block.manifest.a11y.role).length, `${type} in ${preset}`).toBeGreaterThan(0);
      unmount();
    }
  });

  it("formats a stat with its format pipe and never invents a figure", () => {
    const { container } = render(
      <BlockView
        definition={BUILT_IN_BLOCKS.find((block) => block.manifest.type === "stat")!}
        node={{ id: "n_s", type: "stat", props: { label: "Spent", format: "currency:EUR" } }}
        data={{ value: 30 }}
        status="ready"
        width={PHONE}
        onEvent={() => undefined}
      />,
    );
    expect(container.textContent).toContain("€30.00");
  });

  it("uses real labelled buttons with 44 px targets for selectable rows", () => {
    for (const type of ["list", "table"]) {
      const onEvent = vi.fn();
      renderBlock(type, "ready", { interactive: true, onEvent });
      const buttons = screen.getAllByRole("button");
      expect(buttons.length).toBeGreaterThan(0);
      for (const button of buttons) {
        expect(button.getAttribute("aria-label") || button.textContent, type).toBeTruthy();
        expect(Number.parseInt(button.style.minHeight, 10), type).toBeGreaterThanOrEqual(44);
      }
      fireEvent.click(buttons[0]!);
      expect(onEvent).toHaveBeenCalledWith("rowSelect", { row: expect.objectContaining({ id: "a" }) });
      cleanup();
    }
  });

  it("draws status badges from theme tokens and the owner's status words", () => {
    const block = BUILT_IN_BLOCKS.find((candidate) => candidate.manifest.type === "badge")!;
    const { container } = render(
      <BlockThemeProvider theme={{ preset: "studio", status: { words: { "needs-you": "your turn" } } }}>
        <BlockView definition={block} node={{ id: "n_b", type: "badge" }} data={{ status: "needs-you" }} status="ready" width={PHONE} onEvent={() => undefined} />
      </BlockThemeProvider>,
    );
    expect(container.textContent).toContain("your turn");
    expect(container.innerHTML).toContain("var(--status-needs-you)");
  });

  it("switches tabs with real tab controls", () => {
    const block = BUILT_IN_BLOCKS.find((candidate) => candidate.manifest.type === "layout.tabs")!;
    render(
      <BlockView
        definition={block}
        node={{ id: "n_tabs", type: "layout.tabs", props: { tabs: [{ label: "One" }, { label: "Two" }] } }}
        data={{}}
        status="ready"
        width={PHONE}
        onEvent={() => undefined}
      >
        {[<p key="1">first</p>, <p key="2">second</p>]}
      </BlockView>,
    );
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["One", "Two"]);
    for (const tab of tabs) expect(Number.parseInt(tab.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    expect(screen.getByRole("tabpanel").textContent).toBe("first");
  });
});
