// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FactoryTriggers } from "../../../packages/ui/src/team/factory/FactoryTriggers.js";

afterEach(cleanup);
it("changes just the selected trigger and opens the Linear ticket's run", () => {
  const openRun = vi.fn();
  render(<FactoryTriggers onOpenRun={openRun} />);
  // Figma Studio/Agent mark (3030:230): a 16 px brand tile with the harness logo, one per trigger row.
  expect(screen.getAllByRole("img", { name: "Claude Code" })[0]?.getAttribute("data-agent")).toBe("claude");
  expect(screen.getAllByRole("img", { name: "Codex" })[0]?.getAttribute("data-agent")).toBe("codex");
  expect(document.querySelectorAll(".fx-agent-tile")).toHaveLength(6);
  const monday = screen.getByRole("switch", { name: "Weekdays at 09:00" });
  expect(monday.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(monday);
  expect(monday.getAttribute("aria-checked")).toBe("true");
  expect(screen.getAllByRole("switch")).toHaveLength(6);
  fireEvent.click(screen.getByRole("button", { name: "Assigned to Matrix in Linear" }));
  expect(openRun).toHaveBeenCalledWith("linear");
});
