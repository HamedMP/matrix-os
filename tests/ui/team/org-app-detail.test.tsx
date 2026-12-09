// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { OrgAppCatalogGallery } from "../../../packages/ui/src/team/catalog/OrgAppCatalog.js";

it("opens the Finance app request, cancels and submits without granting access", () => {
  render(<OrgAppCatalogGallery />);
  fireEvent.click(screen.getByRole("button", { name: "Request access" }));
  const form = screen.getByRole("dialog", { name: "Request access to Budget planner" });
  fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Request access" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Message to owner" }), { target: { value: "Need it to plan Q1 ops spend" } });
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));
  expect(screen.getByRole("status").textContent).toBe("Request sent");
  expect(screen.getByText("No access")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to org apps" }));
  expect(screen.getByRole("heading", { name: "Org apps" })).toBeTruthy();
});
