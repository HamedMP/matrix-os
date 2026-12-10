// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TeamRosterGallery } from "../../../packages/ui/src/team/TeamRosterGallery.js";

afterEach(cleanup);

it("filters the populated Team frame without mixing people, rabbits and tickets", () => {
  render(<TeamRosterGallery />);
  expect(screen.getByText("Acme Studio · 3 people · 3 rabbits")).toBeTruthy();
  expect(within(screen.getByRole("list", { name: "People" })).getAllByRole("listitem")).toHaveLength(3);
  const rabbits = screen.getByRole("list", { name: "Rabbits" });
  expect(within(rabbits).getAllByText("Employee")).toHaveLength(3);
  expect(within(rabbits).getAllByRole("button", { name: "Teleport" })).toHaveLength(3);
  fireEvent.click(screen.getByRole("tab", { name: "People" }));
  expect(screen.queryByText("Nova")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Rabbits" }));
  expect(screen.queryByText("Yuhan")).toBeNull();
  expect(screen.getByText("Nova")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Tickets" }));
  expect(screen.queryByText("Support engineer")).toBeNull();
  expect(within(screen.getByRole("region", { name: "Team ticket board" })).getByRole("button", { name: /^ENG-745:/ })).toBeTruthy();
});

it("opens the selected person's message and the selected rabbit's computer in the gallery", () => {
  render(<TeamRosterGallery />);
  const nima = screen.getByText("Nima").closest('[role="listitem"]') as HTMLElement;
  fireEvent.click(within(nima).getByRole("button", { name: "Message" }));
  expect(screen.getByRole("heading", { name: "Message Nima" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to Team" }));
  const rex = screen.getByText("Rex").closest("li")!;
  fireEvent.click(within(rex).getByRole("button", { name: "Teleport" }));
  expect(screen.getByRole("heading", { name: "Rex’s computer" })).toBeTruthy();
});

it("opens Nova's 15.2 profile and keeps the selected section through a preview action", () => {
  render(<TeamRosterGallery />);
  fireEvent.click(screen.getByRole("button", { name: "Nova" }));
  expect(screen.getByRole("heading", { name: "Nova" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Computer" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Current tasks" })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Inbox" }));
  expect(screen.getByText(/Can’t sign in after update/)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Current tasks" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Teleport" }));
  expect(screen.getByRole("heading", { name: "Nova’s computer" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to profile" }));
  expect(screen.getByRole("tab", { name: "Inbox" }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
  expect(screen.getByRole("heading", { name: "Team" })).toBeTruthy();
});
