// @vitest-environment jsdom
import React from "react";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ProviderConnectionAttempt,
  ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import { ProviderSettingsSnapshotSchema } from "@matrix-os/contracts";
import {
  AgentsProvidersView,
  type ProviderSettingsMutationIntent,
} from "../../packages/ui/src/agents-providers/AgentsProvidersView";

const now = "2026-08-30T10:00:00.000Z";
const later = "2026-09-30T10:00:00.000Z";

function snapshot(): ProviderSettingsSnapshot {
  const observation = new Date().toISOString();
  const value = {
    contractVersion: 1,
    atomicConnectSupported: true,
    projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 12 },
    revision: 12,
    refreshedAt: now,
    access: { mode: "writable" },
    configurationHarnessKinds: ["hermes", "openclaw", "pi", "opencode"],
    harnessCatalog: [
      { harness: "hermes", displayName: "Hermes", installState: "installed", available: true, runnable: true, setupAction: "none", safeReason: null },
      { harness: "openclaw", displayName: "OpenClaw", installState: "missing", available: true, runnable: false, setupAction: "install", safeReason: "not_installed" },
      { harness: "pi", displayName: "Pi", installState: "installed", available: true, runnable: true, setupAction: "none", safeReason: null },
      { harness: "opencode", displayName: "OpenCode", installState: "installed", available: true, runnable: true, setupAction: "none", safeReason: null },
    ],
    modelProviders: [
      {
        id: "anthropic",
        displayName: "Anthropic",
        models: [
          { id: "anthropic/claude-opus-5", displayName: "Claude Opus 5", enabled: true },
          { id: "anthropic/claude-sonnet-5", displayName: "Claude Sonnet 5", enabled: true },
        ],
      },
      {
        id: "openai",
        displayName: "OpenAI",
        models: [{ id: "openai/gpt-5.6", displayName: "GPT-5.6", enabled: true }],
      },
    ],
    accessSources: [
      {
        id: "matrix_included",
        kind: "matrix_gateway",
        fundingKind: "matrix_included",
        providerId: "anthropic",
        accountId: null,
        displayName: "Matrix AI included credit",
        readiness: {
          state: "ready",
          checkedAt: now,
          staleAfter: later,
          action: "none",
          safeReason: null,
        },
        eligibleModelIds: ["anthropic/claude-opus-5", "anthropic/claude-sonnet-5"],
        usage: {
          kind: "managed_credit",
          authority: "matrix_ledger",
          state: "current",
          scope: "owner_entitlement",
          currency: "USD",
          usedMicrousd: 200_000,
          remainingMicrousd: 750_000,
          limitMicrousd: 1_000_000,
          periodStartedAt: now,
          resetsAt: later,
          asOf: observation,
          chatAvailability: { contractVersion: 1, asOf: observation, eligibleBalanceMicrousd: 1_000_000, availableBalanceMicrousd: 750_000 },
          credit: {
            promotionalBalanceMicrousd: 500_000,
            addonBalanceMicrousd: 500_000,
            creditBalanceMicrousd: 1_000_000,
            reservedMicrousd: 250_000,
            remainingBalanceMicrousd: 750_000,
          },
          budget: {
            monthlyBudgetMicrousd: 1_000_000,
            settledThisMonthMicrousd: 200_000,
            reservedThisMonthMicrousd: 50_000,
            remainingBudgetMicrousd: 750_000,
          },
        },
      },
      {
        id: "owner_anthropic_profile",
        kind: "provider_account",
        fundingKind: "owner_subscription",
        providerId: "anthropic",
        accountId: "account_personal",
        displayName: "Personal Anthropic subscription",
        readiness: {
          state: "ready",
          checkedAt: now,
          staleAfter: later,
          action: "none",
          safeReason: null,
        },
        eligibleModelIds: ["anthropic/claude-opus-5", "anthropic/claude-sonnet-5"],
        usage: {
          kind: "subscription_allowance",
          authority: "provider_allowance",
          state: "current",
          scope: "account",
          usedBasisPoints: 2_500,
          resetsAt: later,
          asOf: now,
        },
      },
      {
        id: "owner_anthropic_key",
        kind: "provider_account",
        fundingKind: "owner_api_key",
        providerId: "anthropic",
        accountId: "account_work",
        displayName: "Work Anthropic key",
        readiness: {
          state: "auth_required",
          checkedAt: now,
          staleAfter: later,
          action: "enter_api_key",
          safeReason: "auth",
        },
        eligibleModelIds: ["anthropic/claude-sonnet-5"],
        usage: {
          kind: "metered_api",
          authority: "matrix_observed",
          state: "current",
          scope: "account",
          currency: "USD",
          observedUsageMicrousd: 125_000,
          providerBalance: null,
          periodStartedAt: now,
          resetsAt: later,
          asOf: now,
        },
      },
      {
        id: "owner_openai_profile",
        kind: "provider_account",
        fundingKind: "owner_subscription",
        providerId: "openai",
        accountId: "account_openai",
        displayName: "Personal OpenAI subscription",
        readiness: {
          state: "ready",
          checkedAt: now,
          staleAfter: later,
          action: "none",
          safeReason: null,
        },
        eligibleModelIds: ["openai/gpt-5.6"],
        usage: {
          kind: "subscription_allowance",
          authority: "provider_allowance",
          state: "current",
          scope: "account",
          usedBasisPoints: 1_000,
          resetsAt: later,
          asOf: now,
        },
      },
    ],
    accounts: [
      {
        id: "account_personal",
        providerId: "anthropic",
        displayName: "Personal",
        authMethod: "terminal",
        authState: "authenticated",
        lastCheckedAt: now,
        accessSourceId: "owner_anthropic_profile",
        dependencies: { activeChatCount: 2, resumableChatCount: 1, harnessInstanceCount: 1 },
      },
      {
        id: "account_work",
        providerId: "anthropic",
        displayName: "Work",
        authMethod: "api_key",
        authState: "unauthenticated",
        lastCheckedAt: now,
        accessSourceId: "owner_anthropic_key",
        dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 },
      },
      {
        id: "account_openai",
        providerId: "openai",
        displayName: "OpenAI personal",
        authMethod: "oauth",
        authState: "authenticated",
        lastCheckedAt: now,
        accessSourceId: "owner_openai_profile",
        dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 },
      },
    ],
    harnesses: [
      {
        id: "harness_hermes",
        harness: "hermes",
        displayName: "Hermes",
        accentColor: "teal",
        enabled: true,
        version: "1.8.0",
        installState: "installed",
        authState: "authenticated",
        loginMethods: ["terminal", "oauth", "api_key"],
        recommendedLoginMethod: "terminal",
        connectivity: "online",
        accountIds: ["account_personal", "account_work"],
        selectedAccountId: "account_personal",
        accessSourceId: "owner_anthropic_profile",
        route: { kind: "configurable", providerId: "anthropic", modelId: "anthropic/claude-opus-5" },
        activeChatCount: 2,
      },
      {
        id: "harness_claude",
        harness: "claude",
        displayName: "Claude",
        accentColor: "orange",
        enabled: true,
        version: "2.1.251",
        installState: "installed",
        authState: "authenticated",
        loginMethods: ["terminal"],
        recommendedLoginMethod: "terminal",
        connectivity: "online",
        accountIds: ["account_personal"],
        selectedAccountId: null,
        accessSourceId: "matrix_included",
        route: { kind: "fixed", providerId: "anthropic", modelId: "anthropic/claude-opus-5" },
        activeChatCount: 0,
      },
    ],
    gatewayPolicy: {
      accessSourceId: "matrix_included",
      monthlyBudgetMicrousd: 1_000_000,
      allowedModelIds: ["anthropic/claude-opus-5"],
      topUpEnabled: true,
    },
  } as ProviderSettingsSnapshot;
  Object.assign(value, {
    configurationHarnessKinds: ["hermes", "opencode", "pi", "openclaw"],
    supportedActions: [
      "add_harness", "update_harness", "set_harness_enabled", "set_route",
      "select_account", "select_access_source", "start_login", "logout_account",
      "remove_account", "reassign_account", "set_gateway_budget", "set_gateway_allowlist",
      "add_credit", "submit_api_key",
    ],
  });
  return value;
}

function snapshotWithNativeCodexProfile(nativeOwner: "pi" | "opencode" | "hermes"): ProviderSettingsSnapshot {
  const next = snapshot();
  next.modelProviders.push({ id: "openai-codex", displayName: "OpenAI Codex",
    models: [{ id: "openai-codex:gpt-5.6-sol", displayName: "GPT-5.6 Sol", enabled: true }] });
  next.accessSources.push({
    id: `harness_${nativeOwner}_openai-codex`, kind: "harness_profile", harness: nativeOwner,
    fundingKind: "owner_account", providerId: "openai-codex", accountId: null,
    displayName: `${nativeOwner} Codex account`,
    readiness: { state: "unknown", checkedAt: now, staleAfter: null, action: "retry", safeReason: "unknown" },
    localObservation: { state: "present_unverified", checkedAt: now, staleAfter: later },
    eligibleModelIds: ["openai-codex:gpt-5.6-sol"],
    usage: { kind: "unavailable", authority: "unavailable", state: "not_applicable", scope: "access_source",
      reason: "provider_does_not_report", asOf: now },
  });
  return next;
}

function setup(overrides: Partial<React.ComponentProps<typeof AgentsProvidersView>> = {}, retainedControls = false) {
  const onMutate = vi.fn<(intent: ProviderSettingsMutationIntent) => void>();
  const props: React.ComponentProps<typeof AgentsProvidersView> = {
    snapshot: snapshot(),
    selectedHarnessId: "harness_hermes",
    onSelectHarness: vi.fn(),
    onRefresh: vi.fn(),
    onMutate,
    onOpenTerminal: vi.fn(),
    onOpenBrowser: vi.fn(),
    onAddCredit: vi.fn(),
    ...overrides,
  };
  const result = render(<AgentsProvidersView {...props} />);
  const selected = props.snapshot.harnesses.find(item=>item.id===props.selectedHarnessId) ?? props.snapshot.harnesses[0];
  if (selected) { const row=result.container.querySelector<HTMLButtonElement>(`button[aria-controls="matrix-ap-details-${selected.id}"]`); if(row)fireEvent.click(row); }
  const advanced = screen.queryByText("Advanced configuration");
  if (retainedControls && advanced) fireEvent.click(advanced);
  if (vi.isMockFunction(props.onSelectHarness)) props.onSelectHarness.mockClear();
  return { ...result, props, onMutate };
}

function setupRetained(overrides: Partial<React.ComponentProps<typeof AgentsProvidersView>> = {}) {
  return setup(overrides, true);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("AgentsProvidersView", () => {
  it("shows and refreshes the separate Preview dictation allowance in Settings", async () => {
    const next = snapshot();
    const source = next.accessSources.find(item => item.id === "matrix_included");
    if (!source || source.usage.kind !== "managed_credit") throw new Error("fixture");
    source.usage.previewQuota = {
      mode: "preview", requestLimit: 25, requestsUsed: 1, requestsRemaining: 24, maxConcurrency: 1,
      expiresAt: "2026-10-20T16:45:00.000Z",
    };
    const speechCapabilities = (requestsUsed: number) => ({
      contractVersion: 1 as const,
      previewQuota: {
        mode: "preview" as const, requestLimit: 25, requestsUsed,
        requestsRemaining: 25 - requestsUsed, maxConcurrency: 1 as const,
        expiresAt: "2026-10-20T16:45:00.000Z",
      },
      fileTranscription: {
        status: "ready" as const,
        dictation: { enabled: true as const, maxBytes: 1_024, maxDurationMs: 120_000,
          maxTranscriptChars: 32_000, supportedMediaTypes: ["audio/wav" as const], languageHints: false },
        ownerAudio: { enabled: false as const },
      },
    });
    const capabilities = vi.fn()
      .mockResolvedValueOnce(speechCapabilities(1))
      .mockResolvedValueOnce(speechCapabilities(2));
    setup({ snapshot: next, speechClient: { capabilities } });

    const allowances = await screen.findByRole("group", { name: "Preview allowances" });
    expect(allowances).toHaveTextContent("Preview Chat24 of 25 requests remaining");
    expect(allowances).toHaveTextContent("Preview dictation24 of 25 requests remaining");

    fireEvent.click(screen.getByRole("button", { name: "Refresh provider status" }));
    await waitFor(() => expect(capabilities).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(allowances).toHaveTextContent("Preview dictation23 of 25 requests remaining"));
  });

  it("shows Codex credential connection without promoting canonical authentication", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-26T00:00:00.000Z"));
    const next = snapshot();
    const source = next.accessSources.find((item) => item.id === "owner_openai_profile")!;
    source.readiness = { state: "unknown", checkedAt: now, staleAfter: null, action: "retry", safeReason: "unknown" };
    source.localObservation = { state: "present_unverified", checkedAt: new Date().toISOString(), staleAfter: new Date(Date.now() + 5_000).toISOString() };
    const account = next.accounts.find((item) => item.id === "account_openai")!;
    account.authState = "unknown";
    next.harnesses = [{
      ...next.harnesses[0]!, id: "harness_codex", harness: "codex", displayName: "Codex",
      enabled: true, configuredEnabled: true, authState: "unknown", connectivity: "unknown",
      selectedAccountId: "account_openai", accountIds: ["account_openai"],
      accessSourceId: "owner_openai_profile",
      route: { kind: "fixed", providerId: "openai", modelId: "openai/gpt-5.6" },
    }];
    const { rerender, props } = setup({ snapshot: next, selectedHarnessId: "harness_codex" });
    expect(screen.getByRole("button", { name: /Codex.*Configured/ })).toBeVisible();
    expect(screen.queryByText(/Local login|visible Terminal flow/)).not.toBeInTheDocument();
    expect(screen.queryByText("Authenticated · Oauth")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(5_001));
    expect(screen.getByRole("button", { name: /Codex.*Not connected/ })).toBeVisible();
    expect(screen.queryByText(/Local login found; access not verified/)).not.toBeInTheDocument();
    next.harnesses[0]!.enabled = false;
    next.harnesses[0]!.configuredEnabled = false;
    rerender(<AgentsProvidersView {...props} snapshot={next} />);
    expect(screen.getByRole("button", { name: /Codex.*Not connected/ })).toBeVisible();
  });
  it.each(["pi", "opencode"] as const)("shows %s connection with independent canonical authentication", (harness) => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-26T00:00:00Z"));
    const next = snapshot();
    const source = { ...next.accessSources[0]!, id: `harness_${harness}_anthropic`, kind: "harness_profile" as const,
      harness, accountId: null, fundingKind: "owner_account" as const,
      readiness: { state: "unknown" as const, checkedAt: null, staleAfter: null, action: "retry" as const, safeReason: "unknown" as const },
      localObservation: { state: "present_unverified" as const, checkedAt: new Date().toISOString(), staleAfter: new Date(Date.now() + 5000).toISOString() } };
    next.accessSources.push(source);
    next.harnesses = [{ ...next.harnesses[0]!, id: `harness_${harness}`, harness, displayName: harness,
      enabled: true, configuredEnabled: true, authState: "unknown", connectivity: "unknown",
      selectedAccountId: null, accountIds: [], accessSourceId: source.id }];
    setup({ snapshot: next, selectedHarnessId: `harness_${harness}` });
    expect(screen.getByRole("button", { name: new RegExp(`${harness}.*Configured`) })).toBeVisible();
    expect(screen.queryByText(/Local login|visible Terminal flow/)).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(5001));
    expect(screen.queryByText("Local login found; access not verified")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: new RegExp(`${harness}.*Not connected`) })).toBeVisible();
  });
  it("shows saved enabled intent separately from unavailable access and permits disabling it", () => {
    const next = snapshot();
    const harness = next.harnesses[0]!;
    Object.assign(harness, {
      harness: "hermes", displayName: "Hermes", enabled: false,
      configuredEnabled: true, connectivity: "offline", authState: "unknown",
      accessSourceId: null,
    });
    const { onMutate } = setup({ snapshot: next });
    expect(screen.getByRole("button", { name: /Hermes.*Not connected/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Hermes.*Disabled/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Enable Hermes" })).not.toBeInTheDocument();
    expect(onMutate).not.toHaveBeenCalled();
  });

  it.each(["pi", "opencode"] as const)("shows Not connected for saved-on %s when authentication is required", (kind) => {
    const next = snapshot();
    Object.assign(next.harnesses[0]!, {
      harness: kind, displayName: kind === "pi" ? "Pi" : "OpenCode",
      enabled: false, configuredEnabled: true, authState: "unauthenticated",
      accessSourceId: "owner_anthropic_key",
    });
    setup({ snapshot: next });
    expect(screen.getByRole("button", { name: new RegExp(`${kind === "pi" ? "Pi" : "OpenCode"}.*Not connected`) })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Check connection" })).not.toBeInTheDocument();
  });

  it("distinguishes a signed-in but deliberately disabled agent", () => {
    const next = snapshot();
    Object.assign(next.harnesses[0]!, {
      enabled: false, configuredEnabled: false, authState: "authenticated",
    });
    setup({ snapshot: next });
    expect(screen.getByRole("button", { name: /Hermes.*Not connected/ })).toBeVisible();
  });

  it("labels a disabled harness without claiming its CLI login was checked", () => {
    const next = snapshot();
    Object.assign(next.harnesses[0]!, {
      enabled: false, configuredEnabled: false, authState: "unknown",
    });
    setup({ snapshot: next });
    expect(screen.getByRole("button", { name: /Hermes.*Not connected/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Hermes.*Signed in/ })).not.toBeInTheDocument();
  });

  it.each(["pi", "opencode"] as const)("uses connection actions rather than a separate Enable for %s", (kind) => {
    const next = snapshot();
    Object.assign(next.harnesses[0]!, { harness: kind, displayName: kind, enabled: false, accessSourceId: null });
    const { onMutate } = setup({ snapshot: next });
    expect(screen.queryByRole("switch", { name: `Enable ${kind}` })).not.toBeInTheDocument();
    expect(onMutate).not.toHaveBeenCalled();
  });

  it("preserves the confirmed login handoff recovery message instead of claiming settings were lost", () => {
    setup({ error: "Sign-in started. Use Continue to open it again." });
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in started. Use Continue to open it again.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("Changes were not saved");
  });

  it("never displays arbitrary upstream error details", () => {
    setup({ error: "Anthropic failed with /opt/private/customer-key" });
    expect(screen.getByRole("alert")).toHaveTextContent("Changes were not saved. Refresh and try again.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("/opt/private");
  });
  it("uses real shipped upstream artwork alongside Claude and Codex design assets", () => {
    const next = snapshot();
    next.harnessCatalog = [];
    next.harnesses = (["claude", "codex", "opencode", "pi"] as const).map((harness) => ({ ...next.harnesses[0]!, id: harness, harness, displayName: harness }));
    const { container } = setup({ snapshot: next, selectedHarnessId: "claude" });
    expect(container.querySelector(".matrix-ap-agent-lettermark")).toBeNull();
    for (const image of container.querySelectorAll<HTMLImageElement>(".matrix-ap-rail-item img")) {
      expect(existsSync(resolve("shell/public", image.getAttribute("src")!.slice(1)))).toBe(true);
      const src = image.getAttribute("src")!;
      const size = src.endsWith("claude.svg") ? "22" : src.endsWith("openai.svg") ? "20" : "24";
      expect(image).toHaveAttribute("width", size);
      expect(image).toHaveAttribute("height", size);
    }
    expect(readFileSync("desktop/electron.vite.config.ts", "utf8")).toContain('publicDir: resolve(__dirname, "../shell/public")');
  });

  it("shows Antigravity under Coding agents, paid through its own account on a fixed route", () => {
    const next = snapshot();
    const modelId = "antigravity:gemini-4-neon-high";
    next.configurationHarnessKinds = [...(next.configurationHarnessKinds ?? []), "antigravity"];
    next.modelProviders.push({ id: "antigravity", displayName: "Antigravity",
      models: [{ id: modelId, displayName: "Gemini 4 Neon (High)", enabled: true }] });
    next.accessSources.push({ id: "harness_antigravity", kind: "harness_profile", harness: "antigravity", fundingKind: "owner_account",
      providerId: "antigravity", accountId: null, displayName: "Antigravity account",
      readiness: { state: "ready", checkedAt: now, staleAfter: later, action: "none", safeReason: null }, eligibleModelIds: [modelId],
      usage: { kind: "unavailable", authority: "unavailable", state: "not_applicable", scope: "access_source", reason: "provider_does_not_report", asOf: now } });
    next.harnesses.push({ ...next.harnesses[0]!, id: "harness_antigravity", harness: "antigravity", displayName: "Antigravity",
      accentColor: null, enabled: true, configuredEnabled: true, installState: "installed", authState: "authenticated", connectivity: "online",
      loginMethods: ["terminal"], recommendedLoginMethod: "terminal", accountIds: [], selectedAccountId: null,
      accessSourceId: "harness_antigravity", route: { kind: "fixed", providerId: "antigravity", modelId }, activeChatCount: 0 });
    const parsed = ProviderSettingsSnapshotSchema.parse(next);
    const { container, onMutate } = setupRetained({ snapshot: parsed, selectedHarnessId: "harness_antigravity" });

    const coding = screen.getByRole("region", { name: "Coding agents" });
    const trigger = within(coding).getByRole("button", { name: /Antigravity/ });
    expect(trigger.querySelector("img")).toHaveAttribute("src", "/agent-logos/antigravity.svg");
    expect(within(screen.getByRole("region", { name: "General agents" })).queryByText("Antigravity")).toBeNull();
    const names = [...coding.querySelectorAll(".matrix-ap-rail-name")].map(node => node.textContent);
    expect(names.indexOf("Antigravity")).toBe(names.length - 1);
    const signal = within(container).getAllByTestId("provider-signal-path").find(node => node.textContent?.includes("Antigravity account"));
    expect(signal).toHaveTextContent("Paid through");
    expect(signal).toHaveTextContent("Gemini 4 Neon (High)");
    expect(screen.getByText("Fixed by Antigravity")).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Paid through" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Display name")).toBeDisabled();
    expect(screen.queryByText(/Matrix AI included credit/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(onMutate).toHaveBeenCalledWith({ type: "set_harness_enabled", harnessInstanceId: "harness_antigravity", enabled: false });
  });

  describe("Antigravity Sign in with Google", () => {
    const google = { id: "google_terminal", providerId: "google", authKind: "subscription", method: "terminal",
      billingKind: "subscription", executionKind: "native", availability: "available" } as const;
    const capability = { harnessInstanceId: "harness_antigravity", harness: "antigravity", displayName: "Antigravity", installState: "installed",
      loginMethods: ["terminal"], apiKeyProviders: [], install: false, uninstall: false, logs: true, connectionOptions: [google] } as const;
    const operation = { id: "workflow_antigravity", harnessInstanceId: "harness_antigravity", kind: "login", state: "running",
      expiresAt: new Date(Date.now() + 600_000).toISOString(), terminalSessionId: "tws_1:tt_1", deviceCode: null, authorizationUrl: null,
      safeFailure: null, connectionOption: google } as const;
    const client = () => ({ capabilities: vi.fn().mockResolvedValue([capability]), start: vi.fn(), startConnection: vi.fn().mockResolvedValue(operation),
      get: vi.fn().mockResolvedValue(operation), cancel: vi.fn(), submitKey: vi.fn(), submitCode: vi.fn(), logs: vi.fn() });
    async function signIn(view: ReturnType<typeof setup>, workflowClient: ReturnType<typeof client>) {
      const card = await screen.findByRole("button", { name: /Sign in with Google/ });
      expect(card).toHaveTextContent("Sign in with your Google account in Terminal");
      fireEvent.click(card);
      await waitFor(() => expect(view.props.onOpenTerminal).toHaveBeenCalledWith("tws_1:tt_1"));
      expect(workflowClient.startConnection).toHaveBeenCalledWith(expect.objectContaining({ harnessInstanceId: "harness_antigravity", optionId: "google_terminal" }), expect.any(AbortSignal));
      expect(workflowClient.start).not.toHaveBeenCalled();
      fireEvent.click(await screen.findByRole("button", { name: "Continue in Terminal" }));
      expect(view.props.onOpenTerminal).toHaveBeenCalledTimes(2);
    }

    it("reaches Sign in with Google from a signed-out agy that has no Settings row yet", async () => {
      const workflowClient = client();
      const view = setup({ workflowClient });
      const coding = await screen.findByRole("region", { name: "Coding agents" });
      fireEvent.click(await within(coding).findByRole("button", { name: /Antigravity/ }));
      await signIn(view, workflowClient);
    });

    it("offers Sign in with Google instead of a generic fallback on a saved signed-out row", async () => {
      const next = snapshot();
      const modelId = "antigravity:gemini-4-neon-high";
      next.configurationHarnessKinds = [...(next.configurationHarnessKinds ?? []), "antigravity"];
      // Projected exactly as Settings fails a saved row closed while agy is signed out.
      next.modelProviders.push({ id: "antigravity", displayName: "Antigravity", models: [{ id: modelId, displayName: "Gemini 4 Neon (High)", enabled: true }] });
      next.accessSources.push({ id: "harness_antigravity", kind: "harness_profile", harness: "antigravity", fundingKind: "owner_account",
        providerId: "antigravity", accountId: null, displayName: "Antigravity account",
        readiness: { state: "auth_required", checkedAt: null, staleAfter: null, action: "connect", safeReason: "auth" }, eligibleModelIds: [],
        usage: { kind: "unavailable", authority: "unavailable", state: "not_applicable", scope: "access_source", reason: "not_authenticated", asOf: null } });
      next.harnesses.push({ ...next.harnesses[0]!, id: "harness_antigravity", harness: "antigravity", displayName: "Antigravity",
        accentColor: null, enabled: false, configuredEnabled: true, installState: "installed", authState: "unauthenticated", connectivity: "offline",
        loginMethods: [], recommendedLoginMethod: null, accountIds: [], selectedAccountId: null,
        accessSourceId: null, routeAvailability: "catalog_unavailable", route: { kind: "fixed", providerId: "antigravity", modelId }, activeChatCount: 0 });
      const workflowClient = client();
      const view = setup({ snapshot: ProviderSettingsSnapshotSchema.parse(next), selectedHarnessId: "harness_antigravity", workflowClient });
      await signIn(view, workflowClient);
      expect(screen.queryByText(/Connection in Settings is unavailable/)).toBeNull();
    });
  });

  it("keeps advertised legacy Terminal login collapsed and never starts it automatically", async () => {
    const next = snapshot();
    next.harnesses[1]!.accountIds = [];
    next.harnesses[1]!.authState = "unauthenticated";
    const onMutate = vi.fn().mockResolvedValue(true);
    setup({ snapshot: next, selectedHarnessId: "harness_claude", onMutate });
    expect(screen.getByRole("button", { name: "Sign in" })).not.toBeVisible();
    expect(onMutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Recommended · Terminal" })).not.toBeInTheDocument();
  });

  it("offers Matrix AI inside Pi and enables its supported route in one action", async () => {
    const next = snapshot();
    const harness = next.harnesses[0]!;
    Object.assign(harness, { harness: "pi", displayName: "Pi", enabled: false, accountIds: [], selectedAccountId: null, accessSourceId: null });
    const onMutate = vi.fn().mockResolvedValue(false);
    setup({ snapshot: next, onMutate });
    const connection = screen.getByRole("group", { name: "Pi connection" });
    await act(async () => { fireEvent.click(within(connection).getByRole("button", { name: /Use Matrix AI/ })); });
    expect(onMutate).toHaveBeenCalledWith({
      type: "set_route", harnessInstanceId: harness.id,
      route: { kind: "configurable", providerId: "anthropic", modelId: "anthropic/claude-opus-5" },
      accessSourceId: "matrix_included", accountId: null, enableHarness: true,
    });
    expect(screen.queryByRole("switch", { name: "Enable Pi" })).not.toBeInTheDocument();
    expect(within(connection).getByRole("button", { name: /Own account/ })).toBeVisible();
  });

  it("renders a selected policy-authorized Matrix source ready when the policy anchor uses another source", () => {
    const next = snapshot();
    const harness = next.harnesses[0]!;
    const primary = next.accessSources[0]!;
    next.modelProviders.push({
      id: "cloudflare",
      displayName: "Cloudflare Workers AI",
      models: [{ id: "@cf/zai-org/glm-5.3-flash", displayName: "GLM", enabled: true }],
    });
    next.accessSources.push({
      ...primary,
      id: "matrix_cloudflare",
      providerId: "cloudflare",
      displayName: "Matrix AI Cloudflare",
      eligibleModelIds: ["@cf/zai-org/glm-5.3-flash"],
    });
    next.gatewayPolicy!.allowedModelIds.push("@cf/zai-org/glm-5.3-flash");
    Object.assign(harness, {
      harness: "pi",
      displayName: "Pi",
      accessSourceId: "matrix_cloudflare",
      route: { kind: "configurable", providerId: "cloudflare", modelId: "@cf/zai-org/glm-5.3-flash" },
    });
    const { rerender, props } = setup({ snapshot: next, selectedHarnessId: harness.id });
    let gateway = screen.getByRole("region", { name: "Matrix AI" });
    expect(within(gateway).getByText("Ready")).toBeVisible();
    expect(within(gateway).getByText("Selected for Pi")).toBeVisible();

    const unauthorized = structuredClone(next);
    unauthorized.gatewayPolicy!.allowedModelIds = ["anthropic/claude-opus-5"];
    rerender(<AgentsProvidersView {...props} snapshot={unauthorized} />);
    gateway = screen.getByRole("region", { name: "Matrix AI" });
    expect(within(gateway).queryByText("Ready")).not.toBeInTheDocument();
    expect(within(gateway).queryByText("Selected for Pi")).not.toBeInTheDocument();
    expect(within(gateway).getByRole("button", { name: "Check again" })).toBeVisible();
  });

  it("keeps Matrix AI upstream providers private in an agent route", () => {
    const next = snapshot();
    const harness = next.harnesses[0]!;
    Object.assign(harness, {
      harness: "opencode",
      displayName: "OpenCode",
      accessSourceId: "matrix_cloudflare",
      selectedAccountId: null,
      route: {
        kind: "configurable",
        providerId: "cloudflare",
        modelId: "@cf/zai-org/glm-5.3-flash",
      },
    });
    next.modelProviders.push({
      id: "cloudflare",
      displayName: "Cloudflare Workers AI",
      models: [{
        id: "@cf/zai-org/glm-5.3-flash",
        displayName: "GLM 5.3 Flash",
        enabled: true,
      }],
    });
    next.accessSources.push({
      ...next.accessSources[0]!,
      id: "matrix_cloudflare",
      kind: "matrix_gateway",
      fundingKind: "matrix_included",
      providerId: "cloudflare",
      accountId: null,
      displayName: "Matrix AI",
      eligibleModelIds: ["@cf/zai-org/glm-5.3-flash"],
    });
    next.gatewayPolicy!.allowedModelIds.push("@cf/zai-org/glm-5.3-flash");

    setupRetained({ snapshot: next });

    expect(screen.queryByLabelText("Model provider")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Model")).toHaveValue("@cf/zai-org/glm-5.3-flash");
    expect(screen.getByRole("option", { name: "GLM 5.3 Flash" })).toBeVisible();
    expect(screen.queryByText("Cloudflare Workers AI")).not.toBeInTheDocument();
    expect(screen.queryByText(/Matrix gateway/i)).not.toBeInTheDocument();
    const gateway = screen.getByRole("region", { name: "Matrix AI" });
    expect(within(gateway).getByText("Ready")).toHaveAttribute("data-state", "ready");
    expect(within(gateway).queryByText("Matrix AI connection not verified. Check again.")).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Matrix AI · no separate account" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "OpenCode connection" }))
      .toHaveTextContent("Using Matrix AI");
  });

  it("asks for a runtime update before connecting a disabled agent on a legacy gateway", () => {
    const next = snapshot();
    delete next.atomicConnectSupported;
    Object.assign(next.harnesses[0]!, { harness: "pi", displayName: "Pi", enabled: false });
    const onMutate = vi.fn();
    setup({ snapshot: next, onMutate });
    const connection = screen.getByRole("group", { name: "Pi connection" });
    expect(within(connection).getByRole("button", { name: /Use Matrix AI/ })).toBeDisabled();
    expect(within(connection).getByText(/Update this computer/)).toBeVisible();
    expect(onMutate).not.toHaveBeenCalled();
  });

  it("keeps Matrix route selection compatible with an already-enabled legacy agent", async () => {
    const next = snapshot();
    delete next.atomicConnectSupported;
    Object.assign(next.harnesses[0]!, { harness: "pi", displayName: "Pi", enabled: true });
    const onMutate = vi.fn().mockResolvedValue(true);
    setup({ snapshot: next, onMutate });
    await act(async () => { fireEvent.click(within(screen.getByRole("group", { name: "Pi connection" })).getByRole("button", { name: /Use Matrix AI/ })); });
    expect(onMutate).toHaveBeenCalledWith(expect.objectContaining({ type: "set_route" }));
    expect(onMutate.mock.calls[0]![0]).not.toHaveProperty("enableHarness");
  });

  it("connects and enables a disabled OpenCode agent through its ready own profile", async () => {
    const next = snapshot();
    const harness = next.harnesses[0]!;
    Object.assign(harness, { harness: "opencode", displayName: "OpenCode", enabled: false, accountIds: [], selectedAccountId: null, accessSourceId: null, configuredAccessSourceId: null });
    next.accessSources = [{ ...next.accessSources[0]!, id: "native_opencode", kind: "harness_profile", fundingKind: "owner_account", harness: "opencode", displayName: "OpenCode profile" }];
    const onMutate = vi.fn().mockResolvedValue(true);
    setup({ snapshot: next, onMutate });
    fireEvent.click(within(screen.getByRole("group", { name: "OpenCode connection" })).getByRole("button", { name: /Own account/ }));
    await waitFor(() => expect(onMutate).toHaveBeenCalledWith({
      type: "set_route", harnessInstanceId: harness.id,
      route: { kind: "configurable", providerId: "anthropic", modelId: "anthropic/claude-opus-5" },
      accessSourceId: "native_opencode", accountId: null, enableHarness: true,
    }));
  });

  it("does not describe a disabled saved Matrix route as in use", async () => {
    const next = snapshot();
    Object.assign(next.harnesses[0]!, { harness: "pi", displayName: "Pi", enabled: false, accessSourceId: "matrix_included" });
    const { onMutate } = setup({ snapshot: next });
    const connection = screen.getByRole("group", { name: "Pi connection" });
    expect(within(connection).queryByRole("button", { name: /Using Matrix AI/ })).not.toBeInTheDocument();
    const useMatrix = within(connection).getByRole("button", { name: /Use Matrix AI/ });
    expect(useMatrix).toHaveAttribute("aria-pressed", "false");
    await act(async () => { fireEvent.click(useMatrix); });
    expect(onMutate).toHaveBeenCalledWith(expect.objectContaining({ type: "set_route", enableHarness: true }));
  });

  it("keeps unavailable Matrix AI visible but never makes a blocked OpenCode route selectable", () => {
    const next = snapshot();
    Object.assign(next.harnesses[0]!, { harness: "opencode", displayName: "OpenCode", enabled: false, accessSourceId: null });
    next.gatewayPolicy!.allowedModelIds = [];
    const { onMutate } = setup({ snapshot: next });
    const connection = screen.getByRole("group", { name: "OpenCode connection" });
    expect(within(connection).getByRole("button", { name: /Use Matrix AI/ })).toBeDisabled();
    fireEvent.click(within(connection).getByRole("button", { name: /Use Matrix AI/ }));
    expect(onMutate).not.toHaveBeenCalled();
  });

  it("omits the old saved-account manager even when saved accounts exist", () => {
    const next = snapshot();
    setup({ snapshot: next });
    expect(screen.queryByText("Manage saved accounts")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Log out Work" })).not.toBeInTheDocument();
  });

  it("contains failed managed connection errors without changing the selected route", async () => {
    const next = snapshot();
    Object.assign(next.harnesses[0]!, { harness: "pi", displayName: "Pi", enabled: false, accessSourceId: null });
    setup({ snapshot: next, onMutate: vi.fn().mockRejectedValue(new Error("private provider details")) });
    fireEvent.click(within(screen.getByRole("group", { name: "Pi connection" })).getByRole("button", { name: /Use Matrix AI/ }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Settings could not be updated"));
    expect(screen.queryByRole("switch", { name: "Enable Pi" })).not.toBeInTheDocument();
    expect(screen.queryByText("private provider details")).not.toBeInTheDocument();
  });

  it("derives the last checked label from the snapshot refresh time", () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-08-30T10:02:00.000Z");
    setup();

    expect(screen.getByText("Checked 2 minutes ago")).toBeVisible();
  });

  it("renders the T3-derived expandable agent list with add at the top", () => {
    setup();

    const rail = screen.getByRole("region", { name: "Installed agents" });
    expect(screen.getByRole("button", { name: "Add agent" })).toBeVisible();
    expect(within(rail).getByRole("button", { name: /Hermes.*Connected/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "Hermes configuration" })).not.toBeVisible();
    expect(screen.getByText("Advanced configuration").closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("heading", { name: "Connection" })).toBeVisible();
  });

  it("switches a generic harness to another provider as one coherent route intent", () => {
    const { onMutate } = setupRetained();

    expect(within(screen.getByLabelText("Model provider")).getByRole("option", { name: "OpenAI" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Model provider"), { target: { value: "openai" } });

    expect(onMutate).toHaveBeenCalledWith({
      type: "set_route",
      harnessInstanceId: "harness_hermes",
      route: { kind: "configurable", providerId: "openai", modelId: "openai/gpt-5.6" },
      accessSourceId: "owner_openai_profile",
      accountId: "account_openai",
    });
    expect(onMutate).not.toHaveBeenCalledWith(expect.objectContaining({ type: "set_harness_enabled" }));
  });

  it("emits compatible access-source and account intents and never sends a blank account", () => {
    const next = snapshot();
    const harness = next.harnesses[0]!;
    harness.harness = "pi";
    harness.displayName = "Pi";
    harness.accountIds = ["account_work"];
    harness.route = { kind: "configurable", providerId: "anthropic", modelId: "anthropic/claude-sonnet-5" };
    harness.accessSourceId = "matrix_included";
    harness.selectedAccountId = null;
    next.gatewayPolicy!.allowedModelIds = ["anthropic/claude-opus-5", "anthropic/claude-sonnet-5"];
    const { onMutate } = setupRetained({ snapshot: next });

    fireEvent.change(screen.getByLabelText("Paid through"), { target: { value: "owner_anthropic_key" } });
    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "account_work" } });
    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "" } });

    expect(onMutate).toHaveBeenCalledWith({ type: "select_access_source", harnessInstanceId: "harness_hermes", accessSourceId: "owner_anthropic_key" });
    expect(onMutate).toHaveBeenCalledWith({ type: "select_account", harnessInstanceId: "harness_hermes", accountId: "account_work" });
    expect(onMutate).toHaveBeenCalledWith({ type: "select_access_source", harnessInstanceId: "harness_hermes", accessSourceId: "matrix_included" });
    expect(onMutate).not.toHaveBeenCalledWith(expect.objectContaining({ type: "select_account", accountId: "" }));
  });

  it("keeps fixed harness routes visible but immutable", () => {
    setupRetained({ selectedHarnessId: "harness_claude" });

    expect(screen.getByText("Fixed by Claude")).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Model provider" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeInTheDocument();
    const configuration = screen.getByRole("region", { name: "Claude configuration" });
    expect(within(configuration).queryByText("Anthropic")).not.toBeInTheDocument();
    expect(within(configuration).getAllByText("Claude Opus 5").length).toBeGreaterThan(0);
  });

  it("does not advertise generic configuration mutations for specialized harnesses", () => {
    const { onMutate } = setupRetained({ selectedHarnessId: "harness_claude" });

    expect(screen.queryByRole("switch", { name: "Enable Claude" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Display name")).toBeDisabled();
    fireEvent.click(within(screen.getByTestId("account-account_personal"))
      .getByRole("button", { name: "Log out Personal" }));
    expect(onMutate).toHaveBeenCalledWith({ type: "logout_account", accountId: "account_personal" });

    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    const dialog = screen.getByRole("dialog", { name: "Add agent" });
    expect(within(dialog).queryByRole("radio", { name: "Codex" })).toBeNull();
    expect(within(dialog).queryByRole("radio", { name: "Claude" })).toBeNull();
  });

  it("offers logout independently of login capabilities", () => {
    const independentLogout = snapshot();
    independentLogout.supportedActions = independentLogout.supportedActions.filter((action) => action !== "start_login");
    const claude = independentLogout.harnesses.find((harness) => harness.id === "harness_claude")!;
    claude.loginMethods = [];
    claude.recommendedLoginMethod = null;
    const { onMutate } = setupRetained({ snapshot: independentLogout, selectedHarnessId: "harness_claude" });

    fireEvent.click(within(screen.getByTestId("account-account_personal"))
      .getByRole("button", { name: "Log out Personal" }));

    expect(onMutate).toHaveBeenCalledWith({ type: "logout_account", accountId: "account_personal" });
    expect(screen.queryByRole("button", { name: "Log in Personal" })).not.toBeInTheDocument();
  });

  it("always shows all generic harnesses and explains why unavailable kinds cannot be added", () => {
    const limited = snapshot();
    limited.configurationHarnessKinds = ["hermes", "openclaw"];
    limited.harnessCatalog = limited.harnessCatalog.map((entry) => {
      if (entry.harness === "pi" || entry.harness === "opencode") {
        return { ...entry, available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" };
      }
      return entry;
    });
    setup({ snapshot: limited });

    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    const dialog = screen.getByRole("dialog", { name: "Add agent" });
    expect(within(dialog).getByRole("radio", { name: "Hermes" })).toBeVisible();
    expect(within(dialog).getByRole("radio", { name: "OpenClaw" })).toBeVisible();
    expect(within(dialog).getByRole("radio", { name: "Pi" })).toBeDisabled();
    expect(within(dialog).getByRole("radio", { name: "OpenCode" })).toBeDisabled();
    expect(within(dialog).getAllByText(/Unavailable on this computer/)).toHaveLength(2);
    expect(within(dialog).getByRole("radio", { name: "Pi" }))
      .toHaveAccessibleDescription(/Unavailable on this computer/);
    expect(within(dialog).getByRole("radio", { name: "OpenCode" }))
      .toHaveAccessibleDescription(/Unavailable on this computer/);
  });

  it("shows the truthful setup path for a supported harness that is not installed", () => {
    setup();

    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    const dialog = screen.getByRole("dialog", { name: "Add agent" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "OpenClaw" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(within(dialog).getByText("Install OpenClaw")).toBeVisible();
    expect(within(dialog).getByText(/Installation runs in a visible Terminal/)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("marks access sources that still need authentication and keeps the auth handoff visible", () => {
    setup();

    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    const dialog = screen.getByRole("dialog", { name: "Add agent" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    const sources = within(dialog).getByLabelText("Use AI through");

    expect(within(sources).getByRole("option", {
      name: "Work Anthropic key · setup required",
    })).toBeVisible();
    fireEvent.change(sources, { target: { value: "owner_anthropic_key" } });
    expect(within(dialog).getByText(/Only connections reported ready can continue/)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("shows exact, stale, and unavailable gateway credit without inventing balances", async () => {
    const current = snapshot();
    const usage = current.accessSources[0]!.usage;
    if (usage.kind !== "managed_credit") throw new Error("Expected managed credit fixture");
    // Ordinary Chat credit is bounded by the remaining monthly budget.
    vi.useFakeTimers({toFake: ["Date"]}); vi.setSystemTime(now);
    usage.asOf = now;
    usage.chatAvailability = { contractVersion: 1, asOf: now, eligibleBalanceMicrousd: 1_000_000, availableBalanceMicrousd: 750_000 };
    usage.remainingMicrousd = 250_000;
    usage.budget.remainingBudgetMicrousd = 250_000;
    const { rerender } = setup({ snapshot: current });
    expect(screen.getByText("$0.25")).toBeVisible();
    expect(screen.getByText("$0.20 used of $1.00")).toBeVisible();

    const stale = structuredClone(current);
    stale.accessSources[0]!.usage = { ...stale.accessSources[0]!.usage, state: "stale" } as typeof stale.accessSources[0]["usage"];
    await act(async () => { rerender(<AgentsProvidersView {...setupProps(stale)} />); });
    expect(screen.getByText(/Credit last confirmed/)).toBeVisible();

    const unavailable = structuredClone(current);
    unavailable.accessSources[0]!.usage = {
      kind: "unavailable",
      authority: "unavailable",
      state: "unavailable",
      scope: "owner_entitlement",
      reason: "ledger_not_available",
      asOf: null,
    };
    await act(async () => { rerender(<AgentsProvidersView {...setupProps(unavailable)} />); });
    expect(screen.getByText("Chat credit unavailable")).toBeVisible();
    vi.useRealTimers();
    expect(screen.queryByText("$0.00 remaining")).toBeNull();
  });

  it("offers checkout for verified zero credit but not a broken route or unavailable ledger", async () => {
    const current = snapshot();
    const source = current.accessSources[0]!;
    source.readiness = { state: "unavailable", checkedAt: now, staleAfter: later,
      action: "retry", safeReason: "credit_required" };
    if (source.usage.kind !== "managed_credit") throw new Error("Fixture requires managed credit");
    source.usage.remainingMicrousd = 0;
    source.usage.credit.remainingBalanceMicrousd = 0;
    const { rerender } = setup({ snapshot: current });
    const gateway = screen.getByRole("region", { name: "Matrix AI" });
    expect(within(gateway).getByText("Credit needed")).toBeVisible();
    expect(within(gateway).getByRole("button", { name: "Buy credit" })).toBeEnabled();
    expect(within(gateway).getByText(/Add credit to use Matrix AI/)).toBeVisible();

    const broken = structuredClone(current);
    broken.accessSources[0]!.readiness.safeReason = "provider_unavailable";
    await act(async () => { rerender(<AgentsProvidersView {...setupProps(broken)} />); });
    expect(within(gateway).getByRole("button", { name: "Buy credit" })).toBeEnabled();

    const ledgerMissing = structuredClone(current);
    ledgerMissing.accessSources[0]!.usage = {
      kind: "unavailable", authority: "unavailable", state: "unavailable",
      scope: "owner_entitlement", reason: "ledger_not_available", asOf: null,
    };
    await act(async () => { rerender(<AgentsProvidersView {...setupProps(ledgerMissing)} />); });
    expect(within(gateway).getByRole("button", { name: "Buy credit" })).toBeEnabled();
  });

  it("shows per-account usage and keeps login, logout, and remove distinct", async () => {
    const { onMutate } = setupRetained();
    const personal = screen.getByTestId("account-account_personal");
    const work = screen.getByTestId("account-account_work");

    expect(within(personal).getByText("75% left")).toBeVisible();
    expect(within(personal).getByRole("progressbar", { name: "Personal remaining allowance" })).toHaveAttribute("value", "7500");
    expect(within(work).getByText("$0.13 observed")).toBeVisible();
    fireEvent.click(within(personal).getByRole("button", { name: "Log out Personal" }));
    expect(within(work).queryByRole("button", { name: "Log in Work" })).toBeNull();
    await waitFor(() => expect(within(work).getByRole("button", { name: "Remove Work" })).toBeEnabled());
    fireEvent.click(within(work).getByRole("button", { name: "Remove Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove account" }));

    expect(onMutate).toHaveBeenCalledWith({ type: "logout_account", accountId: "account_personal" });
    expect(onMutate).not.toHaveBeenCalledWith(expect.objectContaining({ type: "start_login" }));
    expect(onMutate).toHaveBeenCalledWith(expect.objectContaining({
      type: "remove_account",
      accountId: "account_work",
      confirmation: "remove_account",
    }));
  });

  it("requires dependency reassignment before removing an account in use", () => {
    const value = snapshot();
    value.harnesses[0]!.harness = "pi";
    const { onMutate } = setupRetained({ snapshot: value });
    const personal = screen.getByTestId("account-account_personal");
    fireEvent.click(within(personal).getByRole("button", { name: "Remove Personal" }));

    const dialog = screen.getByRole("dialog", { name: "Remove Personal" });
    expect(dialog).toHaveTextContent("2 active chats");
    expect(dialog).toHaveTextContent("1 resumable chat");
    expect(within(dialog).queryByRole("button", { name: "Remove account" })).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Reassign to"), { target: { value: "source:matrix_included" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reassign dependencies" }));

    expect(onMutate).toHaveBeenCalledWith(expect.objectContaining({
      type: "reassign_account",
      fromAccountId: "account_personal",
      target: { kind: "access_source", accessSourceId: "matrix_included" },
      scope: "all_dependencies",
    }));
  });

  it("offers only reassignment targets that serve every dependent harness route", () => {
    const value = snapshot();
    value.harnesses[0]!.harness = "pi";
    setupRetained({ snapshot: value });
    fireEvent.click(within(screen.getByTestId("account-account_personal"))
      .getByRole("button", { name: "Remove Personal" }));

    const choices = within(screen.getByRole("dialog", { name: "Remove Personal" }))
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(choices).toContain("Matrix AI included credit");
    expect(choices).not.toContain("Work");
    expect(choices).not.toContain("Work Anthropic key");
  });

  it("does not continue unsupported generic subscription login attempts", async () => {
    const terminalAttempt: ProviderConnectionAttempt = {
      id: "attempt_terminal",
      harnessInstanceId: "harness_hermes",
      accountId: null,
      method: "terminal",
      state: "pending",
      action: { kind: "open_terminal", terminalSessionId: "provider-login-123" },
      expiresAt: later,
      safeFailure: null,
    };
    const onOpenTerminal = vi.fn();
    const onOpenBrowser = vi.fn();
    const { rerender } = setup({ connectionAttempt: terminalAttempt, onOpenTerminal, onOpenBrowser });
    expect(screen.queryByRole("button", { name: "Continue in Terminal" })).toBeNull();
    expect(onOpenTerminal).not.toHaveBeenCalled();

    const browserAttempt: ProviderConnectionAttempt = {
      ...terminalAttempt,
      id: "attempt_browser",
      method: "oauth",
      action: { kind: "open_browser", authorizationPath: "/api/ai/providers/login-attempts/attempt_browser/authorize" },
    };
    await act(async () => { rerender(<AgentsProvidersView {...setupProps(snapshot(), { connectionAttempt: browserAttempt, onOpenTerminal, onOpenBrowser })} />); });
    expect(screen.queryByRole("button", { name: "Continue in browser" })).toBeNull();
    expect(onOpenBrowser).not.toHaveBeenCalled();
  });

  it("controls gateway budget and offers one shared, server-backed add-on package flow", async () => {
    const onRefresh = vi.fn();
    let finishCheckout!: () => void;
    const onAddCredit = vi.fn(() => new Promise<void>((resolve) => { finishCheckout = resolve; }));
    const { onMutate } = setup({ onRefresh, onAddCredit });

    fireEvent.click(screen.getByRole("button", { name: "Refresh provider status" }));
    fireEvent.click(screen.getByRole("button", { name: "Buy credit" }));
    expect(screen.getByRole("dialog", { name: "Add Matrix AI credit" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "$5 credit" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "$10 credit" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to checkout" }));
    expect(screen.getByRole("button", { name: "Opening checkout…" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Monthly budget in USD"), { target: { value: "2.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save budget" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Allow Claude Sonnet 5" }));

    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onAddCredit).toHaveBeenCalledWith(
      "matrix_included",
      "usd_10",
      expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
    );
    expect(onMutate).toHaveBeenCalledWith({ type: "set_gateway_budget", monthlyBudgetMicrousd: 2_500_000 });
    expect(onMutate).toHaveBeenCalledWith({
      type: "set_gateway_allowlist",
      allowedModelIds: ["anthropic/claude-opus-5", "anthropic/claude-sonnet-5"],
    });
    finishCheckout();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add Matrix AI credit" })).toBeNull());
  });

  it("keeps checkout failures safe and retryable inside the shared dialog", async () => {
    const onAddCredit = vi.fn().mockRejectedValue(new Error("postgresql://secret@db.internal"));
    setup({ onAddCredit });
    fireEvent.click(screen.getByRole("button", { name: "Buy credit" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to checkout" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Checkout could not be opened. Try again.");
    expect(screen.queryByText(/postgresql|secret|internal/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Continue to checkout" })).toBeEnabled();
    const firstRequestId = onAddCredit.mock.calls[0]?.[2];
    fireEvent.click(screen.getByRole("button", { name: "Continue to checkout" }));
    await waitFor(() => expect(onAddCredit).toHaveBeenCalledTimes(2));
    expect(onAddCredit.mock.calls[1]?.[2]).toBe(firstRequestId);
  });

  it("keeps the credit dialog open with honest unavailable feedback when eligibility is lost", async () => {
    const current = snapshot();
    const { rerender, props } = setup({ snapshot: current });
    fireEvent.click(screen.getByRole("button", { name: "Buy credit" }));
    expect(screen.getByRole("dialog", { name: "Add Matrix AI credit" })).toBeVisible();
    const unavailable = structuredClone(current);
    unavailable.accessSources[0]!.readiness = {
      state: "unavailable", checkedAt: now, staleAfter: later,
      action: "retry", safeReason: "provider_unavailable",
    };
    rerender(<AgentsProvidersView {...props} snapshot={unavailable} />);
    expect(screen.getByRole("dialog", { name: "Add Matrix AI credit" })).toBeVisible();
    expect(screen.queryByRole("button", {name: "Continue to checkout"})).toBeNull();
    expect(screen.getByText("This funding source is unavailable for credit purchases. Contact support if the problem continues.")).toBeVisible();
    expect(props.onAddCredit).not.toHaveBeenCalled();
    rerender(<AgentsProvidersView {...props} snapshot={current} />);
    expect(screen.getByRole("button", { name: "Continue to checkout" })).toBeEnabled();
  });

  it("shows install, offline, busy, and read-only states without inventing an install capability", () => {
    const base = snapshot();
    base.harnesses.push({
      ...base.harnesses[0]!,
      id: "harness_pi",
      harness: "pi",
      displayName: "Pi",
      enabled: false,
      version: null,
      installState: "missing",
      connectivity: "offline",
      accountIds: [],
      selectedAccountId: null,
      accessSourceId: "matrix_included",
      activeChatCount: 0,
    });
    const { rerender } = setup({ snapshot: base, selectedHarnessId: "harness_pi" });
    expect(screen.getByRole("button", { name: /Pi.*Not installed/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Install Pi" })).not.toBeInTheDocument();
    expect(screen.queryByText("Advanced configuration")).not.toBeInTheDocument();

    const readOnly = structuredClone(base);
    readOnly.access = { mode: "read_only", reason: "remote_policy" };
    Object.assign(readOnly, { supportedActions: [] });
    rerender(<AgentsProvidersView {...setupProps(readOnly, { selectedHarnessId: "harness_pi", busy: true })} />);
    expect(screen.getByRole("status")).toHaveTextContent("Read only");
    expect(screen.queryByRole("button", { name: "Install Pi" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add agent" })).not.toBeInTheDocument();
  });

  it("shows a failed saved route even when it is absent from the selectable catalog", () => {
    const base = snapshot();
    Object.assign(base.harnesses[0]!, {
      connectivity: "offline",
      authState: "failed",
      accessSourceId: null,
      selectedAccountId: null,
      routeAvailability: "catalog_unavailable",
      route: {
        kind: "configurable",
        providerId: "baseten",
        modelId: "baseten:zai-org/GLM-5.3",
      },
    });

    setupRetained({ snapshot: base });

    expect(within(screen.getByLabelText("Model provider"))
      .getByRole("option", { name: "Baseten · Unavailable" })).toBeVisible();
    expect(within(screen.getByLabelText("Model"))
      .getByRole("option", { name: "GLM 5.3 · Unavailable" })).toBeVisible();
    expect(screen.getByText("Saved model catalog unavailable")).toBeVisible();
  });

  it("hides unsupported future account and credit actions without inventing capabilities", () => {
    const limited = snapshot();
    Object.assign(limited, {
      supportedActions: [
        "add_harness", "update_harness", "set_harness_enabled", "set_route",
        "select_account", "select_access_source", "set_gateway_budget", "set_gateway_allowlist",
      ],
    });
    const { props } = setup({ snapshot: limited });

    expect(screen.queryByRole("button", { name: "+ Add account" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Log out Personal" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Personal" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name: "Buy credit"}));
    expect(screen.getByText("Your current access does not allow credit purchases. Ask this computer’s owner to buy credit.")).toBeVisible();
    expect(screen.queryByRole("button", {name: "Continue to checkout"})).toBeNull();
    expect(props.onAddCredit).not.toHaveBeenCalled();
  });

  it("renders platform-authoritative gateway policy as read-only", () => {
    const authoritative = snapshot();
    authoritative.supportedActions = authoritative.supportedActions.filter((action) =>
      action !== "set_gateway_budget" && action !== "set_gateway_allowlist");
    const { onMutate } = setup({ snapshot: authoritative });

    expect(screen.queryByLabelText("Monthly budget in USD")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save budget" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Allow Claude Sonnet 5" })).not.toBeInTheDocument();
    const gateway = screen.getByRole("region", { name: "Matrix AI" });
    expect(within(gateway).getByText("Managed by your workspace")).toBeVisible();
    expect(within(gateway).getByText("$0.75")).toBeVisible();
    expect(within(gateway).getByText("Claude Opus 5")).toBeVisible();
    expect(within(gateway).queryByText("Claude Sonnet 5")).not.toBeInTheDocument();
    expect(onMutate).not.toHaveBeenCalled();
  });

  it("adds a harness from the top-rail flow without collecting credentials", () => {
    const { onMutate } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    const dialog = screen.getByRole("dialog", { name: "Add agent" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "OpenCode" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add agent" }));

    expect(onMutate).toHaveBeenCalledWith(expect.objectContaining({
      type: "add_harness",
      harness: "opencode",
      displayName: "OpenCode",
      accountId: null,
    }));
    expect(within(dialog).queryByLabelText(/API key/i)).toBeNull();
  });

  it("offers direct adapters only routes backed by portable credentials", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    const dialog = screen.getByRole("dialog", { name: "Add agent" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "OpenCode" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(within(within(dialog).getByLabelText("Use AI through"))
      .getByRole("option", { name: "Matrix AI included credit" })).toBeVisible();
    expect(within(within(dialog).getByLabelText("Use AI through"))
      .queryByRole("option", { name: "Personal Anthropic subscription" })).toBeNull();
    expect(within(within(dialog).getByLabelText("Use AI through"))
      .getByRole("option", { name: "Work Anthropic key · setup required" })).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(within(dialog).queryByLabelText("Model provider")).toBeNull();
  });

  it.each([
    ["hermes", "pi"], ["hermes", "opencode"],
    ["openclaw", "pi"], ["openclaw", "opencode"],
  ] as const)("does not offer a foreign %s route using the %s Codex profile", (harness, nativeOwner) => {
    const next = snapshotWithNativeCodexProfile(nativeOwner);
    Object.assign(next.harnesses[0]!, { harness, displayName: harness });
    const { onMutate } = setupRetained({ snapshot: next });
    const providerPicker = within(screen.getByLabelText("Model provider"));

    expect(providerPicker.queryByRole("option", { name: "OpenAI Codex" })).toBeNull();
    expect(providerPicker.getByRole("option", { name: "Anthropic" })).toBeVisible();
    expect(providerPicker.getByRole("option", { name: "OpenAI" })).toBeVisible();
    expect(onMutate).not.toHaveBeenCalled();
  });

  it("offers only Hermes's own native Codex source without claiming authenticated subscription access", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(now));
    const next = snapshotWithNativeCodexProfile("hermes");
    const source = next.accessSources.find((row) => row.harness === "hermes")!;
    source.readiness = { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" };
    source.localObservation = { state: "present_unverified", checkedAt: now, staleAfter: "2026-08-30T10:00:05Z" };
    Object.assign(next.harnesses[0]!, { harness: "hermes", displayName: "Hermes", selectedAccountId: null, accountIds: [],
      accessSourceId: source.id, authState: "unknown", connectivity: "unknown",
      route: { kind: "configurable", providerId: "openai-codex", modelId: "openai-codex:gpt-5.6-sol" } });
    const { onMutate } = setupRetained({ snapshot: next });
    expect(within(screen.getByLabelText("Model provider")).getByRole("option", { name: "OpenAI Codex" })).toBeVisible();
    expect(screen.getByLabelText("Model")).toHaveValue("openai-codex:gpt-5.6-sol");
    expect(screen.getByText("Hermes manages authentication for this route. Connect or switch accounts in Settings.")).toBeInTheDocument();
    expect(screen.queryByText(/Local login|visible Terminal flow/)).not.toBeInTheDocument();
    expect(onMutate).not.toHaveBeenCalled();
  });

  it.each([
    ["hermes", "pi"], ["hermes", "opencode"],
    ["openclaw", "pi"], ["openclaw", "opencode"],
  ] as const)("preserves the saved %s route reference while marking a foreign %s profile unavailable", (harness, nativeOwner) => {
    const next = snapshotWithNativeCodexProfile(nativeOwner);
    Object.assign(next.harnesses[0]!, {
      harness, displayName: harness, selectedAccountId: null,
      route: { kind: "configurable", providerId: "openai-codex", modelId: "openai-codex:gpt-5.6-sol" },
      accessSourceId: `harness_${nativeOwner}_openai-codex`,
    });
    const savedHarness = structuredClone(next.harnesses[0]!);
    const { onMutate } = setupRetained({ snapshot: next });

    expect(screen.getByTestId("provider-signal-path")).toHaveTextContent("Saved access unavailable");
    expect(screen.getByLabelText("Model provider")).toHaveValue("openai-codex");
    expect(screen.getByLabelText("Model")).toHaveValue("openai-codex:gpt-5.6-sol");
    expect(next.harnesses[0]).toEqual(savedHarness);
    expect(onMutate).not.toHaveBeenCalled();
  });

  it("offers a harness-owned OpenCode catalog as real provider and model choices", () => {
    const native = snapshot();
    Object.assign(native.harnesses[0]!, {
      harness: "opencode",
      displayName: "OpenCode",
      route: { kind: "configurable", providerId: "baseten", modelId: "baseten:deepseek-ai/DeepSeek-V4-Pro" },
      accessSourceId: "harness_opencode_baseten",
      selectedAccountId: null,
    });
    native.modelProviders.push({
      id: "baseten",
      displayName: "Baseten",
      models: [
        { id: "baseten:deepseek-ai/DeepSeek-V4-Pro", displayName: "DeepSeek V4 Pro", enabled: true },
        { id: "baseten:zai-org/GLM-5.3", displayName: "GLM-5.3", enabled: true },
      ],
    });
    native.accessSources.push({
      id: "harness_opencode_baseten",
      kind: "harness_profile",
      harness: "opencode",
      fundingKind: "owner_account",
      providerId: "baseten",
      accountId: null,
      displayName: "OpenCode account",
      readiness: {
        state: "ready",
        checkedAt: now,
        staleAfter: later,
        action: "none",
        safeReason: null,
      },
      eligibleModelIds: [
        "baseten:deepseek-ai/DeepSeek-V4-Pro",
        "baseten:zai-org/GLM-5.3",
      ],
      usage: {
        kind: "unavailable",
        authority: "unavailable",
        state: "not_applicable",
        scope: "access_source",
        reason: "provider_does_not_report",
        asOf: now,
      },
    });
    const { onMutate } = setupRetained({ snapshot: native });
    expect(within(screen.getByLabelText("Model provider"))
      .getByRole("option", { name: "Baseten" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Model provider"), { target: { value: "baseten" } });
    expect(onMutate).toHaveBeenCalledWith(expect.objectContaining({
      type: "set_route",
      harnessInstanceId: "harness_hermes",
      route: { kind: "configurable", providerId: "baseten", modelId: "baseten:deepseek-ai/DeepSeek-V4-Pro" },
      accessSourceId: "harness_opencode_baseten",
      accountId: null,
    }));
    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    const dialog = screen.getByRole("dialog", { name: "Add agent" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "OpenCode" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    fireEvent.change(within(dialog).getByLabelText("Use AI through"), { target: { value: "harness_opencode_baseten" } });
    expect(within(within(dialog).getByLabelText("Use AI through"))
      .getByRole("option", { name: "OpenCode account" })).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(within(within(dialog).getByLabelText("Model provider"))
      .getByRole("option", { name: "Baseten" })).toBeVisible();
    fireEvent.change(within(dialog).getByLabelText("Model provider"), {
      target: { value: "baseten" },
    });
    expect(within(within(dialog).getByLabelText("Model"))
      .getByRole("option", { name: "DeepSeek V4 Pro" })).toBeVisible();
  });

  it("keeps a failed live route visible while its access source is unavailable", () => {
    const unavailable = snapshot();
    Object.assign(unavailable.harnesses[0]!, {
      harness: "opencode",
      displayName: "OpenCode",
      connectivity: "offline",
      authState: "unknown",
      route: {
        kind: "configurable",
        providerId: "baseten",
        modelId: "baseten:zai-org/GLM-5.3",
      },
      accessSourceId: null,
      selectedAccountId: null,
    });
    unavailable.modelProviders.push({
      id: "baseten",
      displayName: "Baseten",
      models: [{ id: "baseten:zai-org/GLM-5.3", displayName: "GLM-5.3", enabled: true }],
    });

    setupRetained({ snapshot: unavailable });

    expect(screen.getByLabelText("Model provider")).toHaveValue("baseten");
    expect(within(screen.getByLabelText("Model provider"))
      .getByRole("option", { name: "Baseten" })).toBeVisible();
    expect(screen.getByLabelText("Model")).toHaveValue("baseten:zai-org/GLM-5.3");
    expect(screen.getByTestId("provider-signal-path")).toHaveTextContent("Not selected");
  });

  it("adds a second instance of an existing harness with its own route and account", () => {
    const { onMutate } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    const dialog = screen.getByRole("dialog", { name: "Add agent" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Hermes" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    fireEvent.change(within(dialog).getByLabelText("Use AI through"), { target: { value: "owner_openai_profile" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    fireEvent.change(within(dialog).getByLabelText("Model provider"), {
      target: { value: "openai" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add agent" }));

    expect(onMutate).toHaveBeenCalledWith({
      type: "add_harness",
      harness: "hermes",
      displayName: "Hermes",
      route: { kind: "configurable", providerId: "openai", modelId: "openai/gpt-5.6" },
      accessSourceId: "owner_openai_profile",
      accountId: "account_openai",
    });
  });

  it("does not offer a model outside the selected Matrix gateway allowlist", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    const dialog = screen.getByRole("dialog", { name: "Add agent" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "OpenCode" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(within(dialog).getByLabelText("Use AI through")).toHaveValue("matrix_included");
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(within(within(dialog).getByLabelText("Model"))
      .queryByRole("option", { name: "Claude Sonnet 5" })).toBeNull();
  });
});

function setupProps(
  nextSnapshot: ProviderSettingsSnapshot,
  overrides: Partial<React.ComponentProps<typeof AgentsProvidersView>> = {},
): React.ComponentProps<typeof AgentsProvidersView> {
  return {
    snapshot: nextSnapshot,
    selectedHarnessId: "harness_hermes",
    onSelectHarness: vi.fn(),
    onRefresh: vi.fn(),
    onMutate: vi.fn(),
    onOpenTerminal: vi.fn(),
    onOpenBrowser: vi.fn(),
    onAddCredit: vi.fn(),
    ...overrides,
  };
}


it("keeps the real grouped Claude row Connecting until scoped refresh settles", async () => {
  vi.useFakeTimers();
  const next = snapshot(); const row = next.harnesses.find(h=>h.harness === "claude")!;
  row.authState = "unauthenticated";row.enabled=false;row.configuredEnabled=false;
  const option = {id:"claude:anthropic:browser",providerId:"anthropic",authKind:"subscription",method:"browser",billingKind:"subscription",executionKind:"native",availability:"available"} as const;
  const operation = {id:"new-login",harnessInstanceId:row.id,kind:"login",state:"running",expiresAt:new Date(Date.now()+60000).toISOString(),terminalSessionId:null,deviceCode:null,authorizationUrl:null,safeFailure:null,connectionOption:option} as const;
  let finish!: (s:ProviderSettingsSnapshot)=>void;
  const fresh = new Promise<ProviderSettingsSnapshot>(resolve=>{finish=resolve;});
  const onRefreshForConnection=vi.fn(()=>fresh);
  const workflowClient = {capabilities:vi.fn().mockResolvedValue([{harnessInstanceId:row.id,harness:"claude",displayName:"Claude Code",installState:"installed",loginMethods:["browser"],apiKeyProviders:[],install:false,uninstall:false,logs:false,connectionOptions:[option]}]),start:vi.fn(),startConnection:vi.fn().mockResolvedValue(operation),get:vi.fn().mockResolvedValue({...operation,state:"succeeded"}),cancel:vi.fn(),submitKey:vi.fn(),submitCode:vi.fn(),logs:vi.fn()};
  const view = setup({snapshot:next,selectedHarnessId:row.id,workflowClient,onRefreshForConnection});
  await act(async()=>{});
  await act(async()=>fireEvent.click(screen.getByRole("button",{name:/Claude account · Sign in in browser/})));
  await act(()=>vi.advanceTimersByTimeAsync(2000));
  expect(onRefreshForConnection).toHaveBeenCalledOnce();
  expect(screen.getByRole("status",{name:"Updating connection"})).toBeVisible();
  expect(screen.getByRole("button",{name:/Claude Code.*Connecting/})).toBeVisible();
  const connected=structuredClone(next);const current=connected.harnesses.find(h=>h.id===row.id)!;
  const checkedAt = new Date().toISOString();
  // Successful native completion selects the exact CLI account. Merely marking
  // the historical Matrix-funded binding authenticated cannot connect Claude.
  connected.accessSources.push({
    id: "owner_claude_profile", kind: "provider_account", fundingKind: "owner_account",
    providerId: "anthropic", accountId: "owner_claude_profile", displayName: "Claude account",
    eligibleModelIds: [current.route.modelId],
    readiness: { state: "unknown", checkedAt, staleAfter: null, action: "retry", safeReason: "unknown" },
    usage: { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account",
      reason: "provider_does_not_report", asOf: checkedAt },
  });
  connected.accounts.push({
    id: "owner_claude_profile", providerId: "anthropic", displayName: "Claude account", authMethod: "terminal",
    authState: "authenticated", lastCheckedAt: checkedAt, accessSourceId: "owner_claude_profile",
    dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 1 },
  });
  Object.assign(current, { authState: "authenticated", enabled: true, configuredEnabled: true, connectivity: "unknown",
    accessSourceId: "owner_claude_profile", selectedAccountId: "owner_claude_profile", accountIds: ["owner_claude_profile"] });
  connected.refreshedAt=checkedAt;
  ProviderSettingsSnapshotSchema.parse(connected);
  await act(async()=>{view.rerender(<AgentsProvidersView {...view.props} snapshot={connected} />);finish(connected);});
  expect(screen.queryByRole("status",{name:"Updating connection"})).not.toBeInTheDocument();
  expect(screen.getByRole("button",{name:/Claude Code.*Connected/})).toBeVisible();
});
