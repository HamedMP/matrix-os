// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FactoryQueue } from "../../../packages/ui/src/team/factory/FactoryQueue.js";

afterEach(cleanup);
it("dispatches the selected fixture ticket and opens its run from the running lane", () => {
  const openRun = vi.fn();
  render(<FactoryQueue onOpenRun={openRun} />);
  const ticket = screen.getByRole("row", { name: /OPS-214/ });
  fireEvent.click(within(ticket).getByRole("button", { name: "Dispatch" }));
  fireEvent.click(screen.getByRole("tab", { name: "Running · 5" }));
  fireEvent.click(screen.getByRole("button", { name: "Rotate staging certificates" }));
  expect(openRun).toHaveBeenCalledWith("OPS-214");
});
