// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { WarmTerminalGallery } from "../../packages/ui/src/studio/gallery/WarmTerminalGallery";

afterEach(cleanup);

it("switches to the cold tab, displays its cached output, and retires only the oldest warm tab", () => {
  render(<WarmTerminalGallery />);
  const tabs = screen.getByRole("tablist", { name: "Terminal tabs" });
  const cold = within(tabs).getByRole("tab", { name: "deploy-check" });
  expect(cold.textContent).toContain("cold");
  fireEvent.click(cold);
  expect(cold.getAttribute("aria-selected")).toBe("true");
  expect(cold.textContent).toContain("warm");
  expect(within(tabs).getByRole("tab", { name: "main · shell" }).textContent).toContain("cold");
  expect(screen.getByRole("tabpanel", { name: "deploy-check" }).textContent).toContain("deploy:preview");
  expect(within(tabs).getAllByText("warm")).toHaveLength(3);
  fireEvent.click(within(tabs).getByRole("tab", { name: "fix-ci · claude" }));
  expect(screen.getByRole("tabpanel", { name: "fix-ci · claude" }).textContent).toContain("20 passed");
  expect(screen.getByRole("region", { name: "Terminal speed targets" }).textContent).toContain("< 300 ms");
});
