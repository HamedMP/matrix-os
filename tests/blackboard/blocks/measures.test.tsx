// @vitest-environment jsdom
// Spec 2797 → Catalog (Charts) and "Chart choice is a rule": chart.stacked,
// chart.funnel, chart.heatmap, chart.ring, chart.bullet, chart.scatter and
// chart.number. Faults caught: a chart whose text summary disagrees with its
// data, a target marker drawn from a typed number, an overrun that is not
// flagged, an animated figure that never settles on the bound value, a chart
// the choice rule names but the registry does not have.
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockView, BUILT_IN_BLOCKS, chooseChart, knownBlockTypes } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, data: Record<string, unknown> = {}) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  const view = render(<BlockView definition={definition} node={node} data={data} status="ready" width={720} onEvent={onEvent} />);
  return { onEvent, ...view };
}

describe("chart choice", () => {
  it("names only charts the registry has", () => {
    const known = knownBlockTypes();
    for (const intent of ["parts-over-time", "against-target", "daily-activity", "two-measures", "stages"] as const) {
      expect(known.has(chooseChart({ intent } as Parameters<typeof chooseChart>[0])), intent).toBe(true);
    }
  });
});

describe("chart.stacked", () => {
  it("stacks each period's parts and lists every series in the legend", () => {
    const { container } = show(
      { id: "n_st", type: "chart.stacked", props: { label: "Agent time", x: "day", series: "project", y: "hours" } },
      { rows: [{ day: "M", project: "Recipe box", hours: 3 }, { day: "M", project: "Matrix OS", hours: 1 }, { day: "T", project: "Recipe box", hours: 4 }, { day: "T", project: "Personal", hours: 1 }] },
    );
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Agent time: 2 periods, 3 parts");
    expect(container.querySelectorAll("rect")).toHaveLength(4);
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Recipe box", "Matrix OS", "Personal"]);
  });
});

describe("chart.funnel", () => {
  it("keeps stage order and shows each stage's value", () => {
    show({ id: "n_fu", type: "chart.funnel", props: { label: "stage", value: "people", format: "number" } }, { rows: [{ stage: "Visited", people: 1942 }, { stage: "Opened an app", people: 812 }, { stage: "Published", people: 88 }] });
    const items = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual(["Visited1,942", "Opened an app812", "Published88"]);
  });
});

describe("chart.heatmap", () => {
  it("draws one cell per day from the first week to the last day and summarises active days", () => {
    const { container } = show(
      { id: "n_hm", type: "chart.heatmap", props: { label: "Days you shipped" } },
      { rows: [{ date: "2026-12-07", value: 3 }, { date: "2026-12-09", value: 0 }, { date: "2026-12-16", value: 1 }] },
    );
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Days you shipped: 10 days, 2 active");
    expect(container.querySelectorAll("rect[data-day]")).toHaveLength(10);
  });
});

describe("chart.ring", () => {
  it("draws one ring per row with its share of the maximum", () => {
    show({ id: "n_rg", type: "chart.ring" }, { rows: [{ label: "budget", value: 324, max: 450 }, { label: "runs", value: 9, max: 10 }] });
    expect(screen.getAllByRole("img").map((ring) => ring.getAttribute("aria-label"))).toEqual(["budget: 72%", "runs: 90%"]);
  });
});

describe("chart.bullet", () => {
  const rows = [{ label: "Groceries", value: 412, target: 450 }, { label: "Eating out", value: 188, target: 150 }];

  it("places the target marker from data and flags an overrun of a limit", () => {
    const { container } = show({ id: "n_bu", type: "chart.bullet", props: { format: "currency:EUR" } }, { rows });
    expect(screen.getByText("€412.00 of €450.00")).toBeTruthy();
    const items = screen.getAllByRole("listitem");
    expect(items[1]!.innerHTML).toContain("var(--er)");
    expect(items[0]!.innerHTML).not.toContain("var(--er)");
    expect(container.querySelectorAll("[data-target]")).toHaveLength(2);
  });

  it("treats reaching the target as good when more is better", () => {
    show({ id: "n_bu", type: "chart.bullet", props: { goal: "over" } }, { rows: [{ label: "Savings", value: 820, target: 800 }] });
    expect(screen.getByRole("listitem").innerHTML).toContain("var(--ok)");
  });
});

describe("chart.scatter", () => {
  it("plots one point per row with two numbers and skips the rest", () => {
    const { container } = show({ id: "n_sc", type: "chart.scatter", props: { label: "Time vs tasks", x: "hours", y: "tasks" } }, { rows: [{ hours: 2, tasks: 3 }, { hours: 5, tasks: 8 }, { hours: "x", tasks: 1 }] });
    expect(container.querySelectorAll("circle")).toHaveLength(2);
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Time vs tasks: 2 points");
  });
});

describe("chart.number", () => {
  it("shows the bound figure, formatted, to assistive tech and on screen", () => {
    show({ id: "n_nu", type: "chart.number", props: { label: "Spent", format: "currency:EUR" } }, { value: 1284 });
    expect(screen.getByRole("group").getAttribute("aria-label")).toBe("Spent: €1,284.00");
    expect(screen.getByRole("group").textContent).toContain("€1,284.00");
  });
});
