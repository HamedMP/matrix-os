// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Budgets, BudgetsUpdate } from "@matrix-os/contracts/ai-accounts";
import { BudgetConflictError } from "../../../packages/ui/src/ai-usage/budgets-client.js";
import { BudgetsPanel } from "../../../packages/ui/src/ai-usage/BudgetsPanel.js";

// The shared Select scrolls its highlighted option into view in the browser.
Element.prototype.scrollIntoView ??= vi.fn();
afterEach(cleanup);

// Spec 2792 LC-20, Figma 11.3 (3096:50786). User outcomes: set a monthly cap,
// see "on track" only when there is a cap and spend, and see project caps as
// not tracked rather than $0. Faults caught: a vacuous "on track", a stale
// revision in the write, a fabricated $0.
const base = (overrides: Partial<Budgets> = {}): Budgets => ({
  period: "2026-12", budgets: [], spentMicroUsd: 0, forecastMicroUsd: null, daily: [], revision: 0,
  observedAt: "2026-12-08T12:00:00.000Z", ...overrides,
});

describe("BudgetsPanel", () => {
  it("never says on track without a cap and spend", async () => {
    render(<BudgetsPanel client={{ get: async () => base(), update: vi.fn() }} />);
    expect(await screen.findByText("No cap set")).toBeTruthy();
    expect(screen.queryByText(/On track/)).toBeNull();
  });

  it("shows the forecast against the cap, and project spend as not tracked", async () => {
    const budgets = base({
      spentMicroUsd: 2_422_000_000, forecastMicroUsd: 2_890_000_000, revision: 3,
      daily: [{ day: "2026-12-01", cumulativeMicroUsd: 400_000_000 }, { day: "2026-12-08", cumulativeMicroUsd: 2_422_000_000 }],
      budgets: [
        { scope: "owner", scopeId: "owner", label: "All usage", capMicroUsd: 3_000_000_000, onCap: "switch", spentMicroUsd: 2_422_000_000, reached: [80] },
        { scope: "project", scopeId: "kiki", label: "kiki", capMicroUsd: 600_000_000, onCap: "pause", spentMicroUsd: null, reached: [] },
      ],
    });
    render(<BudgetsPanel client={{ get: async () => budgets, update: vi.fn() }} />);
    expect(await screen.findByText("On track to $2,890 by Dec 31")).toBeTruthy();
    expect(screen.getByText("Cap $3,000")).toBeTruthy();
    const card = screen.getByText("One limit across every account.").closest("details");
    expect(card?.open).toBe(false);
    expect(card?.querySelector("summary")?.textContent).toContain("$3,000 a month");
    expect(screen.getByRole("heading", { name: "Caps" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "When a cap is reached" }).textContent).toContain("Switch to next account");
    expect(screen.getByText("If no accounts are left")).toBeTruthy();
    expect(screen.getByText("Pause and ask me once.")).toBeTruthy();
    const fallback = screen.getByRole("combobox", { name: "If no accounts are left" });
    fireEvent.keyDown(fallback, { key: "ArrowDown" });
    const option = await screen.findByRole("option", { name: "Pause and ask" });
    fireEvent.keyDown(option, { key: "Escape" });
    expect(screen.getByText("$2,422 of $3,000")).toBeTruthy();
    expect(screen.getByText("Spend not tracked yet · cap $600")).toBeTruthy();
    expect(screen.queryByRole("progressbar", { name: "kiki budget used" })).toBeNull();
  });

  it("keeps the cap draft visible when a conflict reload fails", async () => {
    const get = vi.fn().mockResolvedValueOnce(base()).mockRejectedValueOnce(new Error("offline"));
    const update = vi.fn().mockRejectedValueOnce(new BudgetConflictError());
    render(<BudgetsPanel client={{ get, update }} />);
    const amount = await screen.findByRole("textbox", { name: "Monthly cap in dollars" });
    fireEvent.change(amount, { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Set cap" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Reload");
    expect((amount as HTMLInputElement).value).toBe("500");
  });

  it("sets an owner cap with the current revision and keeps other caps", async () => {
    const updates: BudgetsUpdate[] = [];
    const existing = base({ revision: 2, budgets: [{ scope: "agent", scopeId: "ci-medic", label: "CI Medic", capMicroUsd: 150_000_000, onCap: "pause", spentMicroUsd: null, reached: [] }] });
    render(<BudgetsPanel client={{ get: async () => existing, update: async (update) => { updates.push(update); return existing; } }} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Monthly cap in dollars" }), { target: { value: "3000" } });
    fireEvent.click(screen.getByRole("button", { name: "Set cap" }));
    await vi.waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0]).toEqual({
      baseRevision: 2,
      budgets: [
        { scope: "owner", scopeId: "owner", label: "All usage", capMicroUsd: 3_000_000_000, onCap: "ask" },
        { scope: "agent", scopeId: "ci-medic", label: "CI Medic", capMicroUsd: 150_000_000, onCap: "pause" },
      ],
    });
  });
});
