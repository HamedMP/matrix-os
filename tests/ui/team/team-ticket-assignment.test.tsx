// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { TeamRosterGallery } from "../../../packages/ui/src/team/TeamRosterGallery.js";

it("filters assignees and updates only the selected ticket when moving from a rabbit to a person", () => {
  render(<TeamRosterGallery />);
  fireEvent.click(screen.getByRole("tab", { name: "Tickets" }));
  const ticket = () => screen.getByRole("button", { name: /^ENG-745:/ });
  fireEvent.click(ticket());
  const dialog = screen.getByRole("dialog", { name: "Assign ENG-745" });
  expect(within(dialog).getByRole("button", { name: /Nova/ }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.change(within(dialog).getByRole("searchbox"), { target: { value: "QA" } });
  expect(within(dialog).queryByRole("button", { name: /Yuhan/ })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: /Rex/ }));
  fireEvent.click(screen.getByRole("button", { name: "View ENG-745 run" }));
  expect(screen.getByRole("heading", { name: "ENG-745 · Rex" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to board" }));
  expect(within(ticket()).getByRole("img", { name: "Rex" })).toBeTruthy();
  fireEvent.click(ticket());
  fireEvent.click(screen.getByRole("button", { name: /Yuhan.*4 open/ }));
  expect(within(ticket()).getByRole("img", { name: "Yuhan" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "View ENG-745 run" })).toBeNull();
  expect(within(screen.getByRole("button", { name: /^ENG-733:/ })).getByRole("img", { name: "Yuhan" })).toBeTruthy();
});

it("keeps ticket actions separate from assignment and marks each card with its assignee color", () => {
  render(<TeamRosterGallery />);
  fireEvent.click(screen.getByRole("tab", { name: "Tickets" }));
  const yuhan = screen.getByRole("button", { name: /^ENG-733:/ });
  const rabbit = screen.getByRole("button", { name: /^ENG-745:/ });
  const yuhanCard = yuhan.closest(".team-ticket-slot")! as HTMLElement;
  const rabbitCard = rabbit.closest(".team-ticket-slot")! as HTMLElement;

  expect(yuhanCard.dataset.assigneeColor).toBe("purple");
  expect(rabbitCard.dataset.assigneeColor).toBe("rabbit");
  fireEvent.click(within(yuhanCard).getByRole("button", { name: "Workspace for ENG-733" }));
  expect(screen.getByRole("heading", { name: "ENG-733 · Workspace" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to board" }));
  fireEvent.click(screen.getByRole("button", { name: "Start agent for ENG-733" }));
  expect(screen.getByRole("heading", { name: "ENG-733 · Claude" })).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: /^Assign/ })).toBeNull();
});
