// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TeamRosterGallery } from "../../../packages/ui/src/team/TeamRosterGallery.js";

afterEach(cleanup);

it("opens Nova’s view-only desktop from the profile and returns to the selected section", () => {
  render(<TeamRosterGallery />);
  fireEvent.click(screen.getByRole("button", { name: "Nova" }));
  fireEvent.click(screen.getByRole("tab", { name: "Computer" }));
  fireEvent.click(within(screen.getByRole("tabpanel", { name: "Computer" })).getByRole("button", { name: "Teleport" }));

  const desktop = screen.getByRole("region", { name: "Nova’s computer" });
  expect(within(desktop).getByText(/View only.*Nova keeps working/)).toBeTruthy();
  expect(within(desktop).getByRole("region", { name: "Terminal" })).toBeTruthy();
  expect(within(desktop).getByRole("heading", { name: "Files" })).toBeTruthy();
  expect(within(desktop).getByRole("heading", { name: "Flaky reconnect test" })).toBeTruthy();
  expect(within(desktop).getByRole<HTMLButtonElement>("button", { name: "Take control" }).disabled).toBe(true);

  fireEvent.click(within(desktop).getByRole("button", { name: "Leave" }));
  expect(screen.getByRole("tab", { name: "Computer", selected: true })).toBeTruthy();
});
