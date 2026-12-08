// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AgentsProvidersView } from "../../packages/ui/src/agents-providers/AgentsProvidersView";
import { snapshot } from "./provider-managed-credit-fixture";

it("opens the selected route from the Studio table while keeping account management reachable", () => {
  const data = snapshot();
  const pi = {...data.harnesses[0]!, id: "pi_default", harness: "pi" as const, displayName: "Pi", enabled: true,
    route: {kind: "configurable" as const, modelId: "sonnet", providerId: "anthropic"}, accessSourceId: data.accessSources[0]!.id};
  data.harnesses.push(pi);
  const select = vi.fn();
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={select}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const table = within(screen.getByRole("table", { name: "Harnesses and model routes" }));
  expect(table.getAllByRole("columnheader").map(th => th.textContent)).toEqual(["Harness", "Paid through", "Default model", "Status"]);
  const row = table.getByRole("row", { name: /^Pi / });
  expect(within(row).getByText("Matrix AI")).toBeTruthy();
  expect(within(row).getByText("Sonnet")).toBeTruthy();
  expect(within(row).getByText("Anthropic")).toBeTruthy();
  const trigger = within(row).getByRole("button", { name: "Pi" });
  fireEvent.click(trigger);
  expect(select).toHaveBeenCalledWith(pi.id);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(within(table.getByRole("row", { name: /OpenClaw/i })).getByText("Unsupported")).toBeTruthy();
  const accounts = screen.getByText("Accounts and credit").closest("details");
  expect(accounts?.open).toBe(false);
  expect((screen.getByRole("button", { name: /Add account/ }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("Accounts and credit"));
  expect(accounts?.open).toBe(true);
  fireEvent.click(screen.getByText("Accounts and credit"));
  const buy = screen.getByRole("button", { name: "Buy credit" });
  expect(buy.closest("details")).toBeNull();
  fireEvent.click(buy);
  expect(screen.getByRole("dialog")).toBeTruthy();
});

it("shows a saved funding source separately from the unavailable execution route and installation state", () => {
  const data = snapshot();
  const harness = data.harnesses[0]!;
  harness.configuredAccessSourceId = "matrix_included";
  harness.authState = "authenticated";
  harness.enabled = true;
  harness.accessSourceId = null;
  const props = { studioRoutes: true, snapshot: data, selectedHarnessId: null, onSelectHarness: vi.fn(),
    onRefresh: vi.fn(), onMutate: vi.fn(), onOpenTerminal: vi.fn(), onOpenBrowser: vi.fn(), onAddCredit: vi.fn() };
  const view = render(<AgentsProvidersView {...props} />);
  const row = within(screen.getByRole("row", {name: /Claude Code/}));
  expect(row.getByText("Matrix AI · saved")).toBeTruthy();
  expect(row.getByText("Route unavailable")).toBeTruthy();
  expect(row.queryByText("Connected")).toBeNull();
  view.rerender(<AgentsProvidersView {...props} snapshot={{...data, harnesses: [{...harness,
    installState: "installing", routeAvailability: "catalog_unavailable"}]}} />);
  expect(row.getByText("Installing")).toBeTruthy();
});

it("opens the advertised harness connection flow without starting sign-in automatically", async () => {
  const data = snapshot();
  const harness = data.harnesses[0]!;
  const option = {id:"claude:anthropic:browser", providerId:"anthropic", authKind:"subscription", method:"browser",
    billingKind:"subscription", executionKind:"native", availability:"available"};
  const client = { capabilities: vi.fn().mockResolvedValue([{harnessInstanceId: harness.id, harness: harness.harness, displayName: harness.displayName,
    installState: "installed", loginMethods: ["browser"], apiKeyProviders: [], install:false, uninstall:false, logs:false, connectionOptions:[option]}]),
    start:vi.fn(), startConnection:vi.fn(), get:vi.fn(), cancel:vi.fn(), submitKey:vi.fn(), logs:vi.fn() };
  render(<AgentsProvidersView studioRoutes snapshot={data} workflowClient={client} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const add = screen.getByRole("button", {name: "Add account"});
  await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(add);
  expect(await screen.findByRole("button", {name: /Claude account · Sign in in browser/})).toBeTruthy();
  expect(client.startConnection).not.toHaveBeenCalled();
});

it("does not label an expired observation Ready in a retained provider snapshot", () => {
  const data = snapshot();
  const source = data.accessSources[0]!;
  source.readiness.staleAfter = new Date(Date.now() - 10_000).toISOString();
  const harness = data.harnesses[0]!;
  Object.assign(harness, {id: "pi_default", harness: "pi", displayName: "Pi", enabled: true, authState: "authenticated", accessSourceId: source.id,
    route: {kind: "configurable", providerId: "anthropic", modelId: "sonnet"}});
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const row = within(screen.getByRole("row", { name: /^Pi / }));
  expect(row.getByText("Status out of date")).toBeTruthy();
  expect(row.queryByText("Ready")).toBeNull();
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

it("lets a read-only viewer retry unavailable chat credit without opening checkout", () => {
  const data = snapshot();
  data.access = { mode: "read_only", reason: "insufficient_permission" };
  data.accessSources = [];
  const refresh = vi.fn();
  const buy = vi.fn();
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={refresh} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={buy} />);
  const region = within(screen.getByRole("region", {name: "Matrix AI"}));
  expect(region.getByText("Credit unavailable")).toBeTruthy();
  fireEvent.click(region.getByRole("button", {name: "Retry credit check"}));
  expect(refresh).toHaveBeenCalledOnce();
  expect(buy).not.toHaveBeenCalled();
});
