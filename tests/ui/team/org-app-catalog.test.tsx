// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { OrgAppCatalog } from "../../../packages/ui/src/team/catalog/OrgAppCatalog.js";

it("filters across teams and keeps the selected app's access state", () => {
  const select = vi.fn();
  render(<OrgAppCatalog onSelect={select} onNew={vi.fn()} />);
  expect(screen.getAllByRole("article")).toHaveLength(5);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "BUDGET" } });
  const card = screen.getByRole("article", { name: "Budget planner" });
  expect(screen.queryByRole("heading", { name: "Ops" })).toBeNull();
  fireEvent.click(within(card).getByRole("button", { name: "Request access" }));
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ name: "Budget planner", role: null }));
});
