// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createAgentsFixtureStore } from "../../../packages/ui/src/agents/agents-fixture";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { countsAsNeedsYou } from "../../../packages/ui/src/agents/inbox-model";

HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
afterEach(cleanup);

// Outcome (Figma 85.11): a signed-out harness, an exhausted plan and a guessed "maybe waiting" agent show in
// Activity with their own filters and actions. Faults detected: a guessed item counting toward badges (MC-7.2
// says silent), actions shown that nothing can run, or the sign-in/usage items missing from Activity.
describe("Activity blocked kinds (85.11)", () => {
  it("never counts a guessed maybe-input item as needing you", () => {
    expect(countsAsNeedsYou("agents.maybe_input")).toBe(false);
    expect(countsAsNeedsYou("agents.auth")).toBe(true);
    expect(countsAsNeedsYou("question")).toBe(true);
  });

  it("uses the guessed item's computer and revision when Not blocked is advertised", async () => {
    const store = createAgentsFixtureStore(Date.now, "watchdog");
    try {
      await waitFor(() => expect(store.getSnapshot()[0]!.status).toBe("ready"));
      const act = vi.spyOn(store, "act");
      render(<AgentsPage store={store} device="test" onOpen={vi.fn()} />);
      const card = await screen.findByRole("article", { name: "Might be waiting for input" });
      fireEvent.click(within(card).getByRole("button", { name: "Not blocked" }));
      expect(act).toHaveBeenCalledWith("primary", expect.objectContaining({ kind: "agents.maybe_input" }), { type: "not_blocked", baseRevision: 1 });
      await waitFor(() => expect(screen.queryByRole("article", { name: "Might be waiting for input" })).toBeNull());
      expect(await screen.findByText("Guesses for this agent are hidden for 30 minutes.")).toBeVisible();
    } finally {
      store.stop();
    }
  });

  it("filters and acts on sign-in, usage and maybe items; only handled actions show", async () => {
    const store = createAgentsFixtureStore(Date.now, "watchdog");
    try {
      await waitFor(() => expect(store.getSnapshot()[0]!.status).toBe("ready"));
      const signIn = vi.fn();
      const notBlocked = vi.fn();
      const open = vi.fn();
      render(<AgentsPage store={store} device="test" onOpen={open} blockedActions={{ sign_in: signIn, not_blocked: notBlocked }} />);
      // Deadlock, stalled, sign-in and usage need you; the guessed one does not.
      expect(await screen.findByRole("tab", { name: "Activity 4" })).toBeVisible();
      const filters = within(screen.getByRole("group", { name: "Activity filters" }));
      fireEvent.click(filters.getByRole("button", { name: /Sign-in/ }));
      const auth = screen.getByRole("article", { name: "Codex is signed out on build-server" });
      fireEvent.click(within(auth).getByRole("button", { name: "Sign in to Codex" }));
      expect(signIn).toHaveBeenCalledOnce();
      expect(within(auth).queryByRole("button", { name: "Use another account" })).toBeNull();
      fireEvent.click(within(auth).getByRole("button", { name: "Open" }));
      expect(open).toHaveBeenCalled();
      fireEvent.click(filters.getByRole("button", { name: /Maybe/ }));
      const maybe = screen.getByRole("article", { name: "Might be waiting for input" });
      expect(within(maybe).getByText("Guessed from output")).toBeVisible();
      fireEvent.click(within(maybe).getByRole("button", { name: "Not blocked" }));
      expect(notBlocked).toHaveBeenCalledOnce();
    } finally {
      store.stop();
    }
  });
});
