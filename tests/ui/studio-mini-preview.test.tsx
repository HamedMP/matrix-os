// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { StudioMiniPreview } from "../../packages/ui/src/settings/appearance/StudioMiniPreview";

// Lead qa15: 3g.13's Live preview is a miniature Studio (3b.1) — rail, sidebar, tabs, editor and terminal panes —
// drawn from the live Studio tokens so it follows the chosen palette, accent and mode. Fault: a generic page preview.
afterEach(cleanup);

it("draws a miniature Studio from the Studio tokens", () => {
  const { container } = render(<StudioMiniPreview />);
  const preview = screen.getByRole("img", { name: "Studio preview" });
  for (const part of ["rail", "sidebar", "tabs", "editor", "terminal", "statusbar"]) {
    expect(preview.querySelector(`.mx-mini-studio__${part}`), part).not.toBeNull();
  }
  expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,6}\b/i);
});
