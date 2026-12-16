// @vitest-environment jsdom
// Spec 2797 → Catalog → Layout: layout.orbit (center · rings · angle, read from
// each child's `layout.ring` and `layout.angle`), layout.rail (side · width ·
// sections) and layout.stage (one focus, composer below). Faults caught: a
// child placed off its ring or at the wrong angle, a layout that squeezes at
// phone width instead of stacking, a stage that lets its focus run under the
// host-drawn composer.
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, width = 960) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const children = (node.children ?? []).map((child) => <span key={child.id} data-testid={child.id}>{child.id}</span>);
  return render(<BlockView definition={definition} node={node} data={{}} status="ready" width={width} onEvent={() => undefined}>{children}</BlockView>);
}

/** The wrapper a layout puts around a child. */
function slot(id: string): HTMLElement {
  return screen.getByTestId(id).parentElement!;
}

describe("layout.orbit", () => {
  const node: ViewNode = {
    id: "n_orbit",
    type: "layout.orbit",
    props: { rings: 2 },
    children: [
      { id: "n_day", type: "text" },
      { id: "n_east", type: "chip", layout: { ring: 1, angle: 0 } },
      { id: "n_south", type: "chip", layout: { ring: 2, angle: 90 } },
      { id: "n_auto", type: "chip" },
    ],
  };

  it("puts the first child in the centre and places the others on their ring at their angle", () => {
    show(node);
    expect(slot("n_day").getAttribute("data-orbit")).toBe("center");
    const east = slot("n_east");
    expect(east.style.left).toBe("75%");
    expect(east.style.top).toBe("50%");
    const south = slot("n_south");
    expect(south.style.left).toBe("50%");
    expect(south.style.top).toBe("100%");
    expect(slot("n_auto").getAttribute("data-orbit")).toBe("ring-2");
  });

  it("stacks the centre first at phone width", () => {
    const { container } = show(node, 375);
    expect(container.querySelector("[data-orbit]")).toBeNull();
    expect([...screen.getByRole("group").children].map((child) => child.textContent)).toEqual(["n_day", "n_east", "n_south", "n_auto"]);
  });
});

describe("layout.rail", () => {
  const node: ViewNode = { id: "n_rail", type: "layout.rail", props: { side: "end", width: "sm", label: "Chats" }, children: [{ id: "n_side", type: "list" }, { id: "n_main", type: "chat.thread" }, { id: "n_more", type: "text" }] };

  it("keeps the first child in a fixed-width rail on its side and the rest in the main area", () => {
    show(node);
    const rail = screen.getByRole("complementary", { name: "Chats" });
    expect(rail.textContent).toBe("n_side");
    const layout = rail.parentElement!;
    expect(layout.style.gridTemplateColumns).toBe("minmax(0, 1fr) 200px");
    expect(slot("n_main")).toBe(slot("n_more"));
    expect(slot("n_main").textContent).toBe("n_mainn_more");
    expect(slot("n_main").parentElement).toBe(layout);
  });

  it("puts the rail above the content at phone width", () => {
    show(node, 375);
    const rail = screen.getByRole("complementary", { name: "Chats" });
    expect(rail.parentElement!.style.gridTemplateColumns).toBe("minmax(0, 1fr)");
    expect(rail.parentElement!.firstElementChild).toBe(rail);
  });
});

describe("layout.stage", () => {
  it("centres one focus and keeps room for the composer below", () => {
    show({ id: "n_stage", type: "layout.stage", props: { maxWidth: "md" }, children: [{ id: "n_focus", type: "chart.number" }] });
    const stage = screen.getByRole("region", { name: "Focus" });
    expect(stage.style.paddingBottom).toBe("var(--composer-room, 96px)");
    expect(slot("n_focus").style.maxWidth).toBe("720px");
  });
});
