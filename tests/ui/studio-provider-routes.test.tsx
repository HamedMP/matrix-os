// @vitest-environment jsdom
import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AgentsProvidersView } from "../../packages/ui/src/agents-providers/AgentsProvidersView";
import { SettingsSubpageContext } from "../../packages/ui/src/settings/subpage";
import { StudioAddAccount } from "../../packages/ui/src/agents-providers/StudioAddAccount";
import { projectProviderSettings } from "../../packages/gateway/src/ai-providers/provider-settings-projector";
import { initialProviderSettingsConfiguration } from "../../packages/gateway/src/ai-providers/provider-settings-persistence";
import { providerSettingsCanonicalFixture, providerSettingsFundingSummaryFixture, PROVIDER_SETTINGS_NOW } from "../gateway/provider-settings-test-support";
import { snapshot } from "./provider-managed-credit-fixture";
import { settingsDiscoveryPreview } from "../../packages/gateway/src/ai-providers/settings-discovery-preview";

it("shows saved routes as checking during discovery, then honors confirmed read-only access", () => {
  const saved = initialProviderSettingsConfiguration(providerSettingsCanonicalFixture());
  const preview = settingsDiscoveryPreview(saved, PROVIDER_SETTINGS_NOW, ["pi"]);
  const props = { studioRoutes: true, snapshot: preview, selectedHarnessId: null, onSelectHarness: vi.fn(),
    onRefresh: vi.fn(), onMutate: vi.fn(), onOpenTerminal: vi.fn(), onOpenBrowser: vi.fn(), onAddCredit: vi.fn() };
  const view = render(<AgentsProvidersView {...props} discoveryPending />);
  expect(screen.queryByText("Read only")).toBeNull();
  expect(screen.queryByText(/runtime unavailable|route unavailable|offline/i)).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Checking agents on this computer…");
  const table = within(screen.getByRole("table", { name: "Harnesses on this computer" }));
  expect(table.getAllByText(saved.harnesses[0]!.route.modelId).length).toBeGreaterThan(0);
  expect(table.getAllByText("Checking").length).toBeGreaterThan(0);
  // Lead 93.6 (Figma 3511:248548): checking states carry 93.7's working tone with a spinner.
  const checking = table.getAllByText("Checking")[0]!.closest(".st-pill");
  expect(checking?.getAttribute("data-tone")).toBe("working");
  expect(checking?.querySelector("svg")).not.toBeNull();
  for (const button of table.getAllByRole("button")) expect((button as HTMLButtonElement).disabled).toBe(true);
  view.rerender(<AgentsProvidersView {...props} />);
  expect(screen.getByText("Read only")).toBeTruthy();
});

it("opens the selected route from the Studio table while keeping account management reachable", () => {
  const data = snapshot();
  data.accessSources[0]!.readiness.staleAfter = new Date(Date.now() + 60_000).toISOString();
  data.supportedActions = [];
  const pi = {...data.harnesses[0]!, id: "pi_default", harness: "pi" as const, displayName: "Pi", enabled: true,
    route: {kind: "configurable" as const, modelId: "sonnet", providerId: "anthropic"}, accessSourceId: data.accessSources[0]!.id};
  data.harnesses.push(pi);
  const select = vi.fn();
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={select}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const table = within(screen.getByRole("table", { name: "Harnesses on this computer" }));
  expect(table.getAllByRole("columnheader").map(th => th.textContent)).toEqual(["Harness", "Login here", "Default model", "Status"]);
  const row = table.getByRole("row", { name: /^Pi / });
  expect(within(row).getByText("Matrix AI")).toBeTruthy();
  expect(within(row).getByText("Sonnet")).toBeTruthy();
  expect(within(row).getByText("Anthropic")).toBeTruthy();
  const trigger = within(row).getByRole("button", { name: "Pi" });
  fireEvent.click(trigger);
  expect(select).toHaveBeenCalledWith(pi.id);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(within(table.getByRole("row", { name: /OpenClaw/i })).getByText("Unsupported")).toBeTruthy();
  const accounts = screen.getByRole("button", { name: "Accounts and credit" });
  expect(accounts.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("button", { name: "Refresh provider status" })).toBeNull();
  expect((screen.getByRole("button", { name: /Add account/ }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("Accounts and credit"));
  expect(accounts.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: "Refresh provider status" })).toBeTruthy();
  fireEvent.click(screen.getByText("Accounts and credit"));
  const buy = screen.getByRole("button", { name: "Buy credit" });
  expect(document.getElementById(accounts.getAttribute("aria-controls")!)?.contains(buy)).toBe(false);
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
    start:vi.fn(), startConnection:vi.fn().mockResolvedValue({id:"login-test", harnessInstanceId: harness.id, kind:"login",
      state:"running", expiresAt:new Date(Date.now()+60_000).toISOString(), terminalSessionId:null, deviceCode:null,
      authorizationUrl:null, safeFailure:null, connectionOption:option}), submitCode:vi.fn(), get:vi.fn(), cancel:vi.fn(), submitKey:vi.fn(), logs:vi.fn() };
  render(<AgentsProvidersView studioRoutes snapshot={data} workflowClient={client} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const add = screen.getByRole("button", {name: "Add account"});
  await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(add);
  const signIn = await screen.findByRole("button", {name: /Claude account · Sign in in browser/});
  await waitFor(() => expect(document.activeElement).toBe(signIn));
  expect(client.startConnection).not.toHaveBeenCalled();
  fireEvent.click(signIn);
  expect(client.startConnection).toHaveBeenCalledWith(expect.objectContaining({harnessInstanceId: harness.id, optionId: option.id}), expect.any(AbortSignal));
  await screen.findByText("Finish signing in to Claude");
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
  const retry = region.getByRole("button", {name: "Retry credit check"});
  expect(retry.classList.contains("st-btn")).toBe(true);
  fireEvent.click(retry);
  expect(refresh).toHaveBeenCalledOnce();
  expect(buy).not.toHaveBeenCalled();
});

it("keeps a funded Pi route unavailable when a quiet policy update revokes its selected model", () => {
  const data = snapshot();
  const source = data.accessSources[0]!;
  source.eligibleModelIds.push("opus");
  source.readiness.staleAfter = new Date(Date.now() + 60_000).toISOString();
  const harness = data.harnesses[0]!;
  Object.assign(harness, { harness: "pi", displayName: "Pi", enabled: true, configuredEnabled: true,
    authState: "authenticated", accessSourceId: source.id, configuredAccessSourceId: source.id,
    route: {kind: "configurable", providerId: "anthropic", modelId: "opus"} });
  data.gatewayPolicy!.allowedModelIds = ["opus", "sonnet"];
  data.gatewayPolicy!.effectiveAllowedModelIds = ["sonnet"];
  data.modelProviders.find(p => p.id === "anthropic")!.models.push({id: "opus", displayName: "Opus", enabled: true});
  const props = { studioRoutes: true, snapshot: data, selectedHarnessId: null, onSelectHarness: vi.fn(),
    onRefresh: vi.fn(), onMutate: vi.fn(), onOpenTerminal: vi.fn(), onOpenBrowser: vi.fn(), onAddCredit: vi.fn() };
  render(<AgentsProvidersView {...props} />);
  const row = within(screen.getByRole("row", {name: /^Pi /}));
  expect(row.getByText("Route unavailable")).toBeTruthy();
  expect(row.getByText("Opus")).toBeTruthy();
  expect(row.queryByText("Ready")).toBeNull();
});

it("uses catalog setup status when Hermes is also discovered by the workflow inventory", async () => {
  const data = snapshot();
  const entry = data.harnessCatalog!.find(item => item.harness === "hermes")!;
  Object.assign(entry, {displayName: "Hermes", available: true, runnable: false, installState: "installed", safeReason: "setup_required"});
  entry.setupAction = "open_terminal";
  const setup = vi.fn().mockResolvedValue(true);
  const item = {harnessInstanceId: "hermes_default", harness: "hermes", displayName: "Hermes", installState: "installed",
    loginMethods: [], apiKeyProviders: [], install: false, uninstall: false, logs: false};
  const client = { capabilities: vi.fn().mockResolvedValue([item]), start:vi.fn(), get:vi.fn(), cancel:vi.fn(), submitKey:vi.fn(), logs:vi.fn() };
  render(<AgentsProvidersView studioRoutes snapshot={data} workflowClient={client} onSetupHarness={setup} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  await waitFor(() => expect(document.getElementById("matrix-ap-details-hermes_default-trigger")).toBeTruthy());
  const row = within(screen.getByRole("row", {name: /^Hermes /}));
  expect(row.getByText("Setup required")).toBeTruthy();
  fireEvent.click(row.getByRole("button", {name:"Hermes"}));
  fireEvent.click(screen.getByRole("button", {name:"Open setup in Terminal"}));
  expect(setup).toHaveBeenCalledWith("hermes");
});

it("opens Terminal setup from an installed, configured OpenClaw row when its runtime is stopped", async () => {
  const data = snapshot();
  const entry = data.harnessCatalog!.find(item => item.harness === "openclaw")!;
  Object.assign(entry, {available: true, runnable: false, installState: "installed", setupAction: "open_terminal", safeReason: "setup_required"});
  const harness = {...data.harnesses[0]!, id: "openclaw_default", harness: "openclaw" as const, displayName: "OpenClaw",
    configuredEnabled:false, routeAvailability:"catalog_unavailable" as const, installState: "installed" as const};
  data.harnesses.push(harness);
  const item = {harnessInstanceId: harness.id, harness: harness.harness, displayName: harness.displayName, installState: harness.installState,
    loginMethods: [], apiKeyProviders: [], install: false, uninstall: false, logs: false};
  const client = { capabilities: vi.fn().mockResolvedValue([item]), start:vi.fn(), get:vi.fn(), cancel:vi.fn(), submitKey:vi.fn(), logs:vi.fn() };
  const setup = vi.fn().mockResolvedValue(true);
  render(<AgentsProvidersView studioRoutes snapshot={data} workflowClient={client} onSetupHarness={setup} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const row = within(screen.getByRole("row", {name: /^OpenClaw /}));
  fireEvent.click(row.getByRole("button", {name: "OpenClaw"}));
  fireEvent.click(await screen.findByRole("button", {name: "Open setup in Terminal"}));
  expect(setup).toHaveBeenCalledWith("openclaw");
  expect(row.getByText("Setup required")).toBeTruthy();
  expect(row.getByText("Disabled")).toBeTruthy();
  expect(row.getByText("Route unavailable")).toBeTruthy();
});

it.each(["hermes", "openclaw"] as const)("does not offer credit recovery for a saved Matrix source on %s", kind => {
  const data = snapshot();
  const source = data.accessSources[0]!;
  Object.assign(source.readiness, {safeReason: "credit_required", checkedAt: new Date().toISOString(), staleAfter: new Date(Date.now() + 60_000).toISOString()});
  Object.assign(data.harnesses[0]!, {harness: kind, displayName: "Saved system agent", accessSourceId: null, configuredAccessSourceId: source.id,
    route: {kind: "configurable", providerId: "anthropic", modelId: "sonnet"}});
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  expect(within(screen.getByRole("row", {name: /^Saved system agent /})).queryByText("Credit needed")).toBeNull();
});

it("opens the actual ChatGPT connection action without a harness workflow or starting sign-in", async () => {
  const local = {status: vi.fn().mockResolvedValue({state:"disconnected", scope:"this_device", models:[],
    grant:{revision:0,enabled:false,background:false}, bridgeConnected:false, revocation:"none"}),
    connect:vi.fn(), cancel:vi.fn(), disconnect:vi.fn(), refreshModels:vi.fn(), setGrant:vi.fn()};
  render(<AgentsProvidersView studioRoutes snapshot={snapshot()} localChatgptClient={local} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("button", {name:"Add account"}).getAttribute("aria-haspopup")).toBe("menu"));
  fireEvent.keyDown(screen.getByRole("button", {name:"Add account"}), {key:"ArrowDown"});
  fireEvent.click(await screen.findByRole("menuitem", {name:"Connect ChatGPT"}));
  const connect = await screen.findByRole("button", {name: "Continue with ChatGPT"});
  await waitFor(() => expect(document.activeElement).toBe(connect));
  expect(local.connect).not.toHaveBeenCalled();
});

it("renders an effective Pi route and a rejected native Claude binding from the V3 projector", async () => {
  const now = PROVIDER_SETTINGS_NOW;
  const canonical = providerSettingsCanonicalFixture();
  canonical.drivers.push({...canonical.drivers[1]!, id: "pi", displayName: "Pi"});
  const config = initialProviderSettingsConfiguration(canonical);
  const claude = config.harnesses.find(item => item.harness === "claude")!;
  claude.accessSourceId = "matrix_included";
  claude.route = {kind: "configurable", providerId: "anthropic", modelId: "claude-sonnet-5"};
  const pi = {...claude, id: "pi_account", driverId: "pi", harness: "pi" as const, displayName: "Pi", enabled: true};
  config.harnesses = [claude, pi];
  const {funding, policy} = providerSettingsFundingSummaryFixture();
  const data = await projectProviderSettings({canonical, config, supportedActions: [], now, fundingSummary: funding,
    fundedPolicy: policy, fundedPolicyAuthoritative: true, chatAvailability: {contractVersion: 1, asOf: now.toISOString(),
      eligibleBalanceMicrousd: funding.remainingBalanceMicrousd, availableBalanceMicrousd: funding.remainingBalanceMicrousd}});
  expect(data.harnesses.find(row => row.id === pi.id)?.accessSourceId).toBe("matrix_included");
  expect(data.harnesses.find(row => row.id === claude.id)?.accessSourceId).toBeNull();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now.getTime());
  try {
    render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
      onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
    expect(within(screen.getByRole("row", {name:/^Pi /})).getByText("Ready")).toBeTruthy();
    expect(within(screen.getByRole("row", {name:/Claude Code/})).getByText("Route unavailable")).toBeTruthy();
  } finally { clock.mockRestore(); }
});

it("opens the Web API-key form from the advertised Matrix connection independently of native workflows", async () => {
  const data = snapshot();
  data.supportedActions = [];
  data.matrixAnthropicConnection = {connectionId:"matrix_anthropic_api",providerId:"anthropic",executionKind:"direct_pi",
    billingKind:"api_key",revision:0,enabled:false,credentialGeneration:null,sourceCredentialGeneration:null,
    state:"disconnected",models:[],actions:["connect"],checkedAt:null,staleAfter:null,supports:{rootChat:true,recipeBots:true}};
  const api = {status:vi.fn(),connect:vi.fn(),refresh:vi.fn(),disconnect:vi.fn()};
  render(<AgentsProvidersView studioRoutes snapshot={data} matrixAnthropicClient={api} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", {name: "Add account"}));
  const open = screen.getByRole("button", {name: "Connect Claude"});
  expect(document.activeElement).toBe(open);
  fireEvent.click(open);
  expect(screen.getByLabelText("Anthropic API key")).toBeTruthy();
  expect(api.connect).not.toHaveBeenCalled();
});

it("focuses the retained native sign-in when only the Settings start_login action is available", async () => {
  const data = snapshot();
  const harness = data.harnesses[0]!;
  harness.installState = "installed";
  harness.loginMethods = ["terminal"];
  harness.accountIds = [];
  data.supportedActions = ["start_login"];
  const mutate = vi.fn();
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={mutate} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", {name: "Add account"}));
  const login = await screen.findByRole("button", {name: "Sign in"});
  expect(login.closest("details")?.open).toBe(true);
  expect(document.activeElement).toBe(login);
  expect(mutate).not.toHaveBeenCalled();
});

it("identifies which of two identically named harnesses Add account will open", async () => {
  const first = snapshot().harnesses[0]!;
  const instances = ["sonnet","opus"].map(modelId => ({...first, displayName:"Claude Code", id:modelId,
    loginMethods:["terminal" as const], accountIds:[], route:{...first.route, modelId}}));
  const open = vi.fn();
  render(<StudioAddAccount capabilities={[]} personal={[]} harnesses={instances} accounts={[]} legacyLogin disabled={false} open={open}/>);
  fireEvent.keyDown(screen.getByRole("button", {name:"Add account"}), {key:"ArrowDown"});
  fireEvent.click(await screen.findByRole("menuitem", {name:/Connect Claude Code.*opus/}));
  await waitFor(() => expect(open).toHaveBeenCalledWith("opus", "claude"));
});

it("opens the account pool from the Studio route table and returns to Defaults", async () => {
  render(<AgentsProvidersView studioRoutes snapshot={snapshot()} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()}
    studioAccounts={<h2>Account pool</h2>} studioDefaults={<h2>Defaults</h2>} />);
  expect(screen.getByRole("heading", { name: "Defaults" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Account pool" })).toBeNull();
  const add = screen.getByRole("button", { name: "Add account" });
  if (add.hasAttribute("aria-haspopup")) {
    fireEvent.keyDown(add, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Manage accounts and fallback" }));
  } else {
    fireEvent.click(add);
  }
  expect(await screen.findByRole("heading", { name: "Account pool" })).toBeTruthy();
  expect(screen.queryByRole("table", { name: "Harnesses on this computer" })).toBeNull();
  const back = screen.getByRole("button", { name: "Back to agents and providers" });
  expect(document.activeElement).toBe(back);
  fireEvent.keyDown(back, { key: "Escape" });
  expect(document.activeElement).toBe(add);
  expect(screen.getByRole("table", { name: "Harnesses on this computer" })).toBeTruthy();
});

// Hamed (2026-12-09): accounts are first-class, so the pool has its own visible entry beside Add account
// instead of only a menu item. Fault: the pool was reachable only through Add account › Manage accounts.
it("opens Accounts from its own header button and returns focus to it", async () => {
  render(<AgentsProvidersView studioRoutes snapshot={snapshot()} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()}
    studioAccounts={<h2>Account pool</h2>} studioDefaults={<h2>Defaults</h2>} />);
  const accounts = screen.getByRole("button", { name: "Accounts" });
  fireEvent.click(accounts);
  expect(await screen.findByRole("heading", { name: "Account pool" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to agents and providers" }));
  await waitFor(() => expect(document.activeElement).toBe(accounts));
});

// Figma 93.7 'Settings / Harnesses' (t14m: 'All harnesses' beside Accounts opens a sub-view with '← Agents & providers',
// fed by the V3 snapshot; Set path and the non-native rows stay hidden until WS-15's discovery backend exists).
// Faults: 93.7 unreachable; its statuses drifting from 93.6; a Set path with nothing behind it.
it("opens All harnesses with the same harnesses and statuses, and returns to Agents & providers", async () => {
  const onRefresh = vi.fn();
  render(<AgentsProvidersView studioRoutes snapshot={snapshot()} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={onRefresh} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()}
    studioAccounts={<h2>Account pool</h2>} studioDefaults={<h2>Defaults</h2>} />);
  const routes = screen.getByRole("table", { name: "Harnesses on this computer" });
  const routeRows = within(routes).getAllByRole("row").slice(1).filter((row) => !row.classList.contains("matrix-ap-route-editor"))
    .map((row) => [row.querySelector("th")?.textContent?.trim(), row.querySelector(".st-pill")?.textContent ?? null]);
  const open = screen.getByRole("button", { name: "All harnesses" });
  fireEvent.click(open);
  const catalog = await screen.findByRole("table", { name: "Harnesses on this computer" });
  expect(within(catalog).getByRole("columnheader", { name: "Found" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Defaults" })).toBeNull();
  const catalogRows = within(catalog).getAllByRole("row").slice(1)
    .map((row) => [row.querySelector("th")?.textContent?.trim(), row.querySelector(".st-pill")?.textContent ?? null]);
  expect(catalogRows.map(([name]) => name)).toEqual(routeRows.map(([name]) => name));
  for (const [name, status] of routeRows) if (status) expect(catalogRows).toContainEqual([name, status]);
  expect(screen.queryByRole("button", { name: /Set path/ })).toBeNull();
  // Lead qa10: Figma 93.7 has a Refresh in its header; it re-reads the harnesses.
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(onRefresh).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "Back to agents and providers" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "All harnesses" })));
  expect(within(screen.getByRole("table", { name: "Harnesses on this computer" })).queryByRole("columnheader", { name: "Found" })).toBeNull();
  // Escape closes it too, as on Accounts.
  fireEvent.click(screen.getByRole("button", { name: "All harnesses" }));
  fireEvent.keyDown(await screen.findByRole("button", { name: "Back to agents and providers" }), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("columnheader", { name: "Found" })).toBeNull());
});

// Lead qa19 (Figma 93.7 'Settings / Harnesses'): inside the Settings frame, All harnesses names itself in the
// breadcrumb (the way back) and the body has no back pill. Fault: the pill and 'Settings / Agents & providers'.
it("names All harnesses in the Settings breadcrumb instead of a back pill", async () => {
  const setSubpage = vi.fn();
  render(<SettingsSubpageContext.Provider value={setSubpage}>
    <AgentsProvidersView studioRoutes snapshot={snapshot()} selectedHarnessId={null} onSelectHarness={vi.fn()}
      onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />
  </SettingsSubpageContext.Provider>);
  fireEvent.click(screen.getByRole("button", { name: "All harnesses" }));
  await screen.findByRole("columnheader", { name: "Found" });
  expect(screen.queryByRole("button", { name: "Back to agents and providers" })).toBeNull();
  const sub = setSubpage.mock.calls.at(-1)?.[0] as { label: string; onBack(): void };
  expect(sub.label).toBe("Harnesses");
  act(() => sub.onBack());
  await waitFor(() => expect(screen.queryByRole("columnheader", { name: "Found" })).toBeNull());
  expect(setSubpage).toHaveBeenLastCalledWith(null);
});

// WS-15 93.7 discovery (a95ddeddd1, t14m): Found = version · path, every discovered harness has a row, Set path
// saves through the host and says so when it didn't. Faults: Found without the path; extra harnesses dropped; a
// failed save that looks saved.
it("shows discovered harnesses with version · path and sets a path", async () => {
  const data = snapshot();
  data.harnessDiscovery = { state: "ready", revision: 4, canSetPath: true, harnesses: [
    { id: data.harnesses[0]!.harness, displayName: "x", binary: { state: "found", version: "2.1.4", pathLabel: "~/.local/bin", source: "path" }, overrideSet: false, models: { count: 6, live: true } },
    { id: "cursor", displayName: "Cursor", binary: { state: "not_found_on_path" }, overrideSet: false },
  ] };
  const onSetHarnessPath = vi.fn(async () => false);
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()}
    onSetHarnessPath={onSetHarnessPath} studioAccounts={<h2>Account pool</h2>} />);
  fireEvent.click(screen.getByRole("button", { name: "All harnesses" }));
  const catalog = await screen.findByRole("table", { name: "Harnesses on this computer" });
  expect(within(catalog).getByText("2.1.4 · ~/.local/bin")).toBeTruthy();
  expect(within(catalog).getByRole("row", { name: /Cursor/ })).toBeTruthy();
  fireEvent.click(within(catalog).getByRole("button", { name: "Set path for Cursor" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Path to Cursor" }), { target: { value: "/opt/cursor/bin/cursor" } });
  fireEvent.submit(screen.getByRole("textbox", { name: "Path to Cursor" }).closest("form")!);
  await waitFor(() => expect(onSetHarnessPath).toHaveBeenCalledWith("cursor", "/opt/cursor/bin/cursor"));
  expect((await screen.findByRole("alert")).textContent).toBe("Couldn't set the path. Try again.");
});

// Lead #24e: the host turns harness discovery on only while All harnesses is open. Fault: discovery probing CLIs on
// every Agents & providers load.
it("tells the host when All harnesses opens and closes", () => {
  const onHarnessesOpen = vi.fn();
  render(<AgentsProvidersView studioRoutes snapshot={snapshot()} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()}
    onHarnessesOpen={onHarnessesOpen} />);
  expect(onHarnessesOpen).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "All harnesses" }));
  expect(onHarnessesOpen).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByRole("button", { name: "Back to agents and providers" }));
  expect(onHarnessesOpen).toHaveBeenLastCalledWith(false);
});

// Lead qa14: once discovery has answered, a harness the snapshot still has as 'Checking installation' settles (not
// found → Not installed, found → Installed) on 93.6 and 93.7. Fault: a spinner next to 'Not found on PATH'.
it("settles Checking installation from discovery on both tables", async () => {
  const data = snapshot();
  const harness = data.harnesses[0]!;
  data.harnesses[0] = { ...harness, installState: "unknown", enabled: false, version: null };
  data.harnessDiscovery = { state: "ready", revision: 1, canSetPath: false, harnesses: [
    { id: harness.harness, displayName: "x", binary: { state: "not_found_on_path" }, overrideSet: false },
  ] };
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const routes = screen.getByRole("table", { name: "Harnesses on this computer" });
  expect(within(routes).queryByText("Checking installation")).toBeNull();
  expect(within(routes).getAllByText("Not installed").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: "All harnesses" }));
  const catalog = await screen.findByRole("table", { name: "Harnesses on this computer" });
  expect(within(catalog).queryByText("Checking installation")).toBeNull();
});

// Lead (after dc44611355): 93.6 settles without discovery too. On a loaded snapshot an install state nobody could
// determine reads 'Not installed', never a spinner that waits for All harnesses.
it("settles Checking installation on 93.6 without discovery", () => {
  const data = snapshot();
  const harness = data.harnesses[0]!;
  data.harnesses[0] = { ...harness, installState: "unknown", enabled: false, version: null };
  delete (data as { harnessDiscovery?: unknown }).harnessDiscovery;
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const routes = screen.getByRole("table", { name: "Harnesses on this computer" });
  expect(within(routes).queryByText("Checking installation")).toBeNull();
  expect(within(routes).getAllByText("Not installed").length).toBeGreaterThan(0);
});

// t14m 93.6: the This Mac card sits below the harness table and above Defaults, and leaves with the table.
it("places the computer card above Defaults", () => {
  render(<AgentsProvidersView studioRoutes snapshot={snapshot()} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()}
    studioComputer={<h2>This Mac</h2>} studioDefaults={<h2>Defaults</h2>} />);
  const headings = screen.getAllByRole("heading").map((heading) => heading.textContent);
  expect(headings.indexOf("This Mac")).toBeGreaterThan(-1);
  expect(headings.indexOf("This Mac")).toBeLessThan(headings.indexOf("Defaults"));
  fireEvent.click(screen.getByRole("button", { name: "All harnesses" }));
  expect(screen.queryByRole("heading", { name: "This Mac" })).toBeNull();
});

// Hamed: add subscriptions from the Accounts page itself. Fault: Add account existed only on the routes header.
it("offers Add account on the Accounts page without a Manage accounts item", async () => {
  const { AccountsOverview } = await import("../../packages/ui/src/ai-accounts/AccountsOverview.js");
  const data = snapshot();
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()}
    studioAccounts={<AccountsOverview snapshot={data} now={Date.now()} />} studioDefaults={<h2>Defaults</h2>} />);
  fireEvent.click(screen.getByRole("button", { name: "Accounts" }));
  const card = await screen.findByRole("region", { name: "Accounts" });
  const add = within(card).getByRole("button", { name: /Add account|Manage|Connect/ });
  if (add.hasAttribute("aria-haspopup")) {
    fireEvent.keyDown(add, { key: "Enter" });
    await screen.findAllByRole("menuitem");
    expect(screen.queryByRole("menuitem", { name: "Manage accounts and fallback" })).toBeNull();
  }
});


// Figma 93.6 `3511:248548`: each computer keeps its own logins, so the table says what is signed in here.
// Faults: a harness with no login reading as connected; no way to sign in from its row.
it("says what is signed in on this computer and offers Sign in here", () => {
  const data = snapshot();
  const now = Date.now();
  const own = { ...data.accessSources[0]!, id: "claude_max", kind: "provider_account" as const, fundingKind: "owner_subscription" as const,
    accountId: "acct_max", displayName: "Claude Max", readiness: { ...data.accessSources[0]!.readiness, state: "ready" as const,
      checkedAt: new Date(now).toISOString(), staleAfter: new Date(now + 60_000).toISOString() } };
  data.accessSources.push(own);
  data.harnesses[0] = { ...data.harnesses[0]!, enabled: true, accessSourceId: own.id, authState: "authenticated" };
  const select = vi.fn();
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={select}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const table = within(screen.getByRole("table", { name: "Harnesses on this computer" }));
  expect(within(table.getByRole("row", { name: /^Claude Code/ })).getByText("Signed in here · Claude Max")).toBeTruthy();
  const codex = table.getByRole("row", { name: /^Codex/ });
  expect(within(codex).getByText("Not signed in")).toBeTruthy();
  fireEvent.click(within(codex).getByRole("button", { name: "Sign in to Codex here" }));
  expect(select).toHaveBeenCalledWith("codex_default");
});

// Fault seen live: a saved own-account source that is not ready read "Signed in here" next to "Sign in here", and a
// harness that is not installed read "Signed in here".
it("never says Signed in here without a ready login on an installed harness", () => {
  const data = snapshot();
  const own = { ...data.accessSources[0]!, id: "claude_acct", kind: "provider_account" as const, fundingKind: "owner_subscription" as const,
    accountId: "acct", displayName: "Claude account", readiness: { ...data.accessSources[0]!.readiness, state: "unknown" as const } };
  data.accessSources.push(own);
  data.harnesses[0] = { ...data.harnesses[0]!, accessSourceId: own.id, authState: "unauthenticated" };
  data.harnesses[1] = { ...data.harnesses[1]!, accessSourceId: own.id, installState: "missing" };
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const table = within(screen.getByRole("table", { name: "Harnesses on this computer" }));
  expect(within(table.getByRole("row", { name: /^Claude Code/ })).getByText("Not signed in")).toBeTruthy();
  expect(within(table.getByRole("row", { name: /^Codex/ })).queryByText(/Signed in here/)).toBeNull();
});

// t14m / fid-harness fb89990cf3: OpenCode's free (Zen) models run with no auth.json. The row must read runnable and
// free, never "Not signed in" with a sign-in prompt. Fault: free models looked blocked behind a paid key.
it("shows a keyless OpenCode route as Free and Ready", () => {
  const data = snapshot();
  const source = { ...data.accessSources[0]!, id: "harness_opencode_opencode", kind: "harness_profile" as const, harness: "opencode" as const,
    fundingKind: "owner_account" as const, providerId: "opencode", accountId: null, eligibleModelIds: ["opencode:big-pickle"],
    readiness: { state: "unknown" as const, checkedAt: null, staleAfter: null, action: "retry" as const, safeReason: "unknown" as const },
    localObservation: { state: "not_required" as const, checkedAt: new Date().toISOString(), staleAfter: new Date(Date.now() + 5_000).toISOString() } };
  data.accessSources.push(source);
  data.harnesses.push({ ...data.harnesses[0]!, id: "opencode_default", harness: "opencode", displayName: "OpenCode", enabled: true,
    installState: "installed", authState: "unauthenticated", accessSourceId: source.id,
    route: { kind: "configurable", providerId: "opencode", modelId: "opencode:big-pickle" } });
  render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()}
    onRefresh={vi.fn()} onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
  const row = within(screen.getByRole("table", { name: "Harnesses on this computer" })).getByRole("row", { name: /^OpenCode/ });
  expect(within(row).getByText("Free · no sign-in needed")).toBeTruthy();
  // Lead 93.6 (Figma 3511:248548): Ready is green, as on 93.7. Fault: a ready route drawn as a grey chip.
  expect(within(row).getByText("Ready").closest(".st-pill")?.getAttribute("data-tone")).toBe("done");
  expect(within(row).queryByRole("button", { name: /Sign in to OpenCode here/ })).toBeNull();
});
