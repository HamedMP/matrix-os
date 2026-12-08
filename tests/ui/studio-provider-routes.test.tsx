// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AgentsProvidersView } from "../../packages/ui/src/agents-providers/AgentsProvidersView";
import { snapshot } from "./provider-managed-credit-fixture";

it("opens the selected route from the Studio table while keeping account management reachable", () => {
  const data = snapshot();
  const claude = data.harnesses[0]!;
  claude.accessSourceId = data.accessSources[0]!.id;
  const select = vi.fn();
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={select}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const table = within(screen.getByRole("table", { name: "Harnesses and model routes" }));
  expect(table.getAllByRole("columnheader").map(th => th.textContent)).toEqual(["Harness", "Paid through", "Default model", "Status"]);
  const row = table.getByRole("row", { name: /Claude Code/ });
  expect(within(row).getByText("Matrix AI")).toBeTruthy();
  expect(within(row).getByText("Sonnet")).toBeTruthy();
  const trigger = within(row).getByRole("button", { name: "Claude Code" });
  fireEvent.click(trigger);
  expect(select).toHaveBeenCalledWith(claude.id);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(table.getByRole("row", { name: /OpenClaw/i })).toBeTruthy();
  const accounts = screen.getByText("Accounts and credit").closest("details");
  expect(accounts?.open).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /Add account/ }));
  expect(accounts?.open).toBe(true);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Your subscriptions");
});

it("keeps an unavailable saved route visible without borrowing another funding source", () => {
  const data = snapshot();
  const harness = data.harnesses[0]!;
  harness.routeAvailability = "catalog_unavailable";
  harness.route.modelId = "retired-model";
  data.access = { mode: "read_only", reason: "insufficient_permission" };
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const row = within(screen.getByRole("row", { name: /Claude Code/ }));
  expect(row.getByText("retired-model")).toBeTruthy();
  expect(row.getByText("Route unavailable")).toBeTruthy();
  expect(row.queryByText("Matrix AI")).toBeNull();
  expect(screen.queryByRole("button", { name: /Add account/ })).toBeNull();
});
