// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SuggestionBoard } from "../../../packages/ui/src/brain-onboarding/SuggestionsView";

afterEach(cleanup);

it("keeps app, routine and rabbit decisions in their own groups", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  const decide = vi.fn();
  render(<SuggestionBoard now={now} busy={false} onDecide={decide} groups={[
    { title: "Apps", cards: [{ id: "subscriptions", title: "Subscriptions", why: "Track renewals", status: "accepted", revision: 3, undoUntil: null, artwork: null }] },
    { title: "Routines", cards: [{ id: "brief", title: "Morning brief", why: "Start with today's plan", status: "declined", revision: 2, undoUntil: "2026-12-07T12:05:00Z", artwork: null }] },
    { title: "Rabbits", cards: [{ id: "pip", title: "Pip", subtitle: "Home rabbit", why: "Help with chores", status: "pending", revision: 1, undoUntil: null, artwork: null }] },
  ]} />);

  const apps = within(screen.getByRole("region", { name: "Apps" }));
  const routines = within(screen.getByRole("region", { name: "Routines" }));
  const rabbits = within(screen.getByRole("region", { name: "Rabbits" }));
  expect(apps.getByText("Added")).toBeVisible();
  expect(apps.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(rabbits.getByText("Home rabbit")).toBeVisible();
  fireEvent.click(routines.getByRole("button", { name: "Undo" }));
  fireEvent.click(rabbits.getByRole("button", { name: "Not now" }));
  expect(decide.mock.calls).toEqual([["brief", "undo", 2], ["pip", "not_now", 1]]);
});

it("omits unavailable groups and keeps the remaining app actions busy until the decision settles", () => {
  const decide = vi.fn();
  render(<SuggestionBoard now={Date.now()} busy onDecide={decide} groups={[
    { title: "Apps", cards: [{ id: "people", title: "People", why: "Keep in touch", status: "pending", revision: 1, undoUntil: null, artwork: null }] },
    { title: "Routines", cards: [] },
  ]} />);
  expect(screen.queryByRole("region", { name: "Routines" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Rabbits" })).toBeNull();
  const accept = screen.getByRole("button", { name: "Accept" });
  expect(accept).toBeDisabled();
  fireEvent.click(accept);
  expect(decide).not.toHaveBeenCalled();
});
