// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentSection } from "../../shell/src/components/settings/sections/AgentSection.js";
import { IdentityPersonalitySection } from "../../shell/src/components/settings/sections/IdentityPersonalitySection.js";
import * as checkoutActions from "../../shell/src/lib/ai-credit-checkout.js";
import type { BrowserSpeechClient } from "../../packages/ui/src/speech/browser-client.js";
import { ensureShellSettingsPages } from "../../shell/src/components/settings/studio-settings-pages";
import { settingsPages } from "@matrix-os/ui/settings";
import { HostedChatDefaultsSession } from "../../shell/src/components/settings/sections/chat-defaults-session";
import type { AccountPoolClient } from "@matrix-os/ui/ai-accounts";

// This suite isolates provider workflows; analytics has its own authenticated-panel coverage.
vi.mock("../../shell/src/components/settings/sections/ChatUsageSettings", () => ({ WebChatUsageSettings: () => null }));
vi.mock("@matrix-os/ui/ai-accounts", async (importOriginal) => ({
  ...await importOriginal<typeof import("@matrix-os/ui/ai-accounts")>(),
  AccountPoolCard: ({ client }: { client: AccountPoolClient }) => <button onClick={() => void client.remove("fixture")}>Remove test account</button>,
}));

const providerControllerState = vi.hoisted(() => ({
  snapshot: {} as unknown,
  error: null as string | null,
  mutate: vi.fn(),
  refresh: vi.fn(),
  addCredit: null as null | ((source: string, packageId: "usd_5", requestId: string) => Promise<void>),
  speechClient: null as BrowserSpeechClient | null,
  chat: null as null | { gatewayUrl: string; authorityKey: string; isCurrentAuthority: () => boolean },
  transport: null as null | { getSnapshot(): Promise<unknown> },
}));
vi.mock("../../shell/src/stores/chat-context", () => ({ useChatContext: () => providerControllerState.chat }));
const managedClerk = vi.hoisted(() => ({ user: { id: "owner" }, session: { id: "session", getToken: async () => "fixture-checkout" } }));
vi.mock("@clerk/nextjs", () => ({ useClerk: () => managedClerk }));

vi.mock("@matrix-os/ui", async () => ({
  ...await import("../../packages/ui/src/provider-projection-paths.js"),
  ...await import("../../packages/ui/src/agents-providers/ThisComputerCard.js"),
  ...await import("../../packages/ui/src/agents-providers/harness-catalog-rows.js"),
  ...await import("../../packages/ui/src/agents-providers/provider-workflow-client.js"),
  ...await import("../../packages/ui/src/agents-providers/matrix-anthropic-connection-client.js"),
  ...await import("../../packages/ui/src/speech/browser-client.js"),
  AgentsProvidersView: ({
    studioAccounts,
    onOpenTerminal,
    onOpenBrowser,
    onMutate,
    onAddCredit,
    onHarnessesOpen,
    speechClient,
  }: {
    studioAccounts?: React.ReactNode;
    onOpenTerminal: (sessionId: string) => void;
    onOpenBrowser: (path: string) => void;
    onMutate: (intent: unknown) => Promise<boolean>;
    onAddCredit: (source: string, packageId: "usd_5", requestId: string) => Promise<void>;
    onHarnessesOpen: (open: boolean) => void;
    speechClient: BrowserSpeechClient;
  }) => {
    providerControllerState.addCredit = onAddCredit;
    providerControllerState.speechClient = speechClient;
    return (
    <div>
      <h2>Agents &amp; providers</h2>
      {studioAccounts}
      <button onClick={() => onHarnessesOpen(true)}>All harnesses</button>
      <button onClick={() => onHarnessesOpen(false)}>Back to providers</button>
      <button onClick={() => onOpenTerminal("provider-login")}>Continue in Terminal</button>
      <button onClick={() => onOpenBrowser("/api/ai/providers/login-attempts/attempt-1/authorize")}>Continue in browser</button>
      <button onClick={() => void onMutate({ type: "start_login", harnessInstanceId: "claude", accountId: null, method: "terminal" })}>Sign in</button>
    </div>
    );
  },
  sessionProviderSettingsSnapshotCache: undefined,
  useProviderSettingsController: (input: { transport: NonNullable<typeof providerControllerState.transport> }) => {
    providerControllerState.transport = input.transport;
    return {
      snapshot: providerControllerState.snapshot,
      selectedHarnessId: null,
      connectionAttempt: null,
      busy: false,
      error: providerControllerState.error,
      onSelectHarness: vi.fn(),
      refresh: providerControllerState.refresh,
      mutate: providerControllerState.mutate,
    };
  },
  ProviderSettingsTransportError: class ProviderSettingsTransportError extends Error {
    code: string;
    constructor(code: string) {
      super("Provider settings are unavailable.");
      this.code = code;
    }
  },
}));

afterEach(() => {
  cleanup();
  providerControllerState.snapshot = {};
  providerControllerState.error = null;
  providerControllerState.mutate.mockReset();
  providerControllerState.refresh.mockReset();
  providerControllerState.addCredit = null;
  providerControllerState.speechClient = null;
  providerControllerState.chat = null;
  providerControllerState.transport = null;
  window.history.replaceState({}, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Canvas settings sections", () => {
  it("requests discovery only while All harnesses is open without a computer binding", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    render(<AgentSection studioRoutes />);

    const read = () => expect(providerControllerState.transport!.getSnapshot()).rejects.toThrow();
    await read();
    fireEvent.click(screen.getByRole("button", { name: "All harnesses" }));
    expect(providerControllerState.refresh).toHaveBeenCalledOnce();
    await read();
    fireEvent.click(screen.getByRole("button", { name: "Back to providers" }));
    await read();

    expect(fetcher.mock.calls.map(([url]) => String(url).includes("includeHarnessDiscovery=true"))).toEqual([false, true, false]);
  });

  it("uses the displayed computer for checkout and pool changes despite a conflicting query slot", async () => {
    window.history.replaceState({}, "", "/?runtime=review");
    providerControllerState.chat = { gatewayUrl: window.location.origin, authorityKey: "owner-a", isCurrentAuthority: () => true };
    const checkoutRequest = vi.fn<typeof fetch>(async () => Response.json({ url: "https://checkout.stripe.com/c/pay/cs_fixture" }));
    const navigate = vi.fn();
    const openCheckout = checkoutActions.openWebAiCreditCheckout;
    vi.spyOn(checkoutActions, "openWebAiCreditCheckout").mockImplementation(input => openCheckout({ ...input, fetcher: checkoutRequest, navigate }));
    let activeSlot = "primary";
    const fetcher = vi.fn<typeof fetch>(async input => String(input).endsWith("/api/system/info")
      ? Response.json({ runtime: { handle: "design", runtimeSlot: activeSlot, machineId: "machine_design" } }) : new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    ensureShellSettingsPages();
    const Page = await settingsPages.get("agents-providers")!.load();
    const view = render(<HostedChatDefaultsSession userId="owner" sessionId="session">
      <Page context={{ open: true }} />
    </HostedChatDefaultsSession>);
    await screen.findByText("Remove test account");
    window.history.replaceState({}, "", "/shared/project/demo");
    view.rerender(<HostedChatDefaultsSession userId="owner" sessionId="session"><Page context={{ open: true }} /></HostedChatDefaultsSession>);
    await providerControllerState.addCredit!("matrix", "usd_5", crypto.randomUUID());
    expect(JSON.parse(String(checkoutRequest.mock.calls[0]?.[1]?.body))).toMatchObject({
      runtimeSlot: "primary", expectedTarget: { ownerId: "owner", machineId: "machine_design" },
    });
    expect(new Headers(checkoutRequest.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer fixture-checkout");
    fireEvent.click(screen.getByText("Remove test account"));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith(window.location.origin + "/vm/design/~runtime/primary/api/ai/accounts/pool/fixture",
      expect.objectContaining({ method: "DELETE" })));
    activeSlot = "review";
    await expect(providerControllerState.addCredit!("matrix", "usd_5", crypto.randomUUID())).rejects.toThrow();
    expect(checkoutRequest).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledOnce();
    await screen.findByRole("button", { name: "Retry" });
  });

  it.each([
    ["Main", "design", "primary"],
    ["another handle on the same slot", "other", "owned-9a7e0001"],
  ])("keeps providers unavailable when a Laptop identity read answers for %s", async (_label, handle, slot) => {
    const laptopSlot = "owned-9a7e0001";
    const gatewayUrl = `${window.location.origin}/vm/design/~runtime/${laptopSlot}`;
    providerControllerState.chat = { gatewayUrl, authorityKey: "laptop", isCurrentAuthority: () => true };
    let responseRuntime = { handle, runtimeSlot: slot, machineId: "machine-mismatch" };
    const fetcher = vi.fn<typeof fetch>(async input => String(input).endsWith("/api/system/info")
      ? Response.json({ runtime: responseRuntime })
      : new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    ensureShellSettingsPages();
    const Page = await settingsPages.get("agents-providers")!.load();
    render(<HostedChatDefaultsSession userId="owner" sessionId="session"><Page context={{ open: true }} /></HostedChatDefaultsSession>);

    expect(await screen.findByRole("alert")).toHaveTextContent("Reload Settings to check the selected computer");
    expect(screen.queryByRole("heading", { name: "Agents & providers" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove test account" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(providerControllerState.transport).toBeNull();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([`${gatewayUrl}/api/system/info`]);

    responseRuntime = { handle: "design", runtimeSlot: laptopSlot, machineId: "machine-laptop" };
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Agents & providers" })).toBeVisible();
    await expect(providerControllerState.transport!.getSnapshot()).rejects.toThrow();
    expect(String(fetcher.mock.lastCall?.[0])).toMatch(`${gatewayUrl}/api/ai/provider-settings?`);
  });

  it("retires an open Laptop Settings scope when a later identity read answers for Main", async () => {
    const laptopSlot = "owned-9a7e0001";
    const gatewayUrl = `${window.location.origin}/vm/design/~runtime/${laptopSlot}`;
    providerControllerState.chat = { gatewayUrl, authorityKey: "laptop", isCurrentAuthority: () => true };
    let runtimeSlot = laptopSlot;
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      runtime: { handle: "design", runtimeSlot, machineId: `machine-${runtimeSlot}` },
    }));
    vi.stubGlobal("fetch", fetcher);
    ensureShellSettingsPages();
    const Page = await settingsPages.get("agents-providers")!.load();
    render(<HostedChatDefaultsSession userId="owner" sessionId="session"><Page context={{ open: true }} /></HostedChatDefaultsSession>);
    await screen.findByRole("button", { name: "Remove test account" });
    const addCredit = providerControllerState.addCredit!;

    runtimeSlot = "primary";
    await expect(addCredit("matrix", "usd_5", crypto.randomUUID())).rejects.toThrow("Checkout is unavailable");
    expect(await screen.findByRole("alert")).toHaveTextContent("Reload Settings to check the selected computer");
    expect(screen.queryByRole("button", { name: "Remove test account" })).toBeNull();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `${gatewayUrl}/api/system/info`, `${gatewayUrl}/api/system/info`,
    ]);

    runtimeSlot = laptopSlot;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Remove test account" });
    await expect(addCredit("matrix", "usd_5", crypto.randomUUID())).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("uses Chat's mounted computer for the Studio route table and sign-in after shared navigation", async () => {
    const base = window.location.origin + "/vm/design/~runtime/review";
    providerControllerState.chat = { gatewayUrl: base, authorityKey: "owner-a", isCurrentAuthority: () => true };
    window.history.replaceState({}, "", "/shared/project/demo");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const openTerminal = vi.fn();
    try {
      render(<AgentSection studioRoutes onOpenTerminal={openTerminal} />);
      await expect(providerControllerState.transport!.getSnapshot()).rejects.toThrow();
      expect(String(fetcher.mock.calls[0]?.[0])).toMatch(base + "/api/");
      fireEvent.click(screen.getByRole("button", { name: "Continue in browser" }));
      expect(open.mock.calls[0]?.[0]).toBe(base + "/api/ai/providers/login-attempts/attempt-1/authorize");
      fireEvent.click(screen.getByRole("button", { name: "Continue in Terminal" }));
      expect(openTerminal).toHaveBeenCalledWith("provider-login", { gateway: "/vm/design?runtime=review" });
    } finally { open.mockRestore(); }
  });
  it("keeps provider recovery in Agents & providers", () => {
    providerControllerState.snapshot = null;
    providerControllerState.error = "Provider settings are unavailable.";
    render(<AgentSection />);

    expect(screen.queryByText("GitHub Developer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry provider settings" }));
    expect(providerControllerState.refresh).toHaveBeenCalledOnce();
  });

  it("binds the Settings dictation allowance read to the explicit Preview computer", async () => {
    window.history.replaceState({}, "", "/vm/alice?runtime=studio");
    const capabilities = {
      contractVersion: 1,
      previewQuota: { mode: "preview", requestLimit: 25, requestsUsed: 1, requestsRemaining: 24,
        maxConcurrency: 1, expiresAt: "2026-10-20T16:45:00.000Z" },
      fileTranscription: { status: "ready", dictation: { enabled: true, maxBytes: 1_024,
        maxDurationMs: 120_000, maxTranscriptChars: 32_000, supportedMediaTypes: ["audio/wav"], languageHints: false },
        ownerAudio: { enabled: false } },
    };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(capabilities));
    vi.stubGlobal("fetch", fetcher);
    render(<AgentSection />);

    await expect(providerControllerState.speechClient!.capabilities()).resolves.toMatchObject({
      previewQuota: { requestsRemaining: 24 },
    });
    expect(fetcher).toHaveBeenCalledWith(
      `${window.location.origin}/vm/alice/~runtime/studio/api/speech/capabilities?dictation=extended`,
      expect.objectContaining({ method: "GET", credentials: "include", redirect: "error" }),
    );
  });

  it("preserves the active checkout callback and settlement across ordinary snapshot rerenders", async () => {
    window.history.replaceState({}, "", "/vm/alice?runtime=studio");
    let release!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>(() => new Promise(resolve => { release = resolve; }));
    vi.stubGlobal("fetch", fetcher);
    const navigate = vi.fn();
    const realCheckout = checkoutActions.openWebAiCreditCheckout;
    vi.spyOn(checkoutActions, "openWebAiCreditCheckout").mockImplementation(input => realCheckout({...input, navigate}));
    const view = render(<AgentSection />);
    const original = providerControllerState.addCredit!;
    const pending = original("matrix", "usd_5", crypto.randomUUID()).then(() => true, () => false);
    providerControllerState.snapshot = {revision: 2};
    view.rerender(<AgentSection />);
    expect(providerControllerState.addCredit).toBe(original);
    release(Response.json({url: "https://checkout.stripe.com/c/pay/cs_same_scope"}));
    expect(await pending).toBe(true);
    expect(navigate).toHaveBeenCalledExactlyOnceWith("https://checkout.stripe.com/c/pay/cs_same_scope");
    window.history.replaceState({}, "", "/vm/alice?runtime=other");
    view.rerender(<AgentSection />);
    expect(providerControllerState.addCredit).not.toBe(original);
    await expect(original("matrix", "usd_5", crypto.randomUUID())).rejects.toThrow("Checkout is unavailable.");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(["runtime", "computer", "unmount"])(
    "cancels checkout and rejects a late URL after %s changes in the rendered caller",
    async (change) => {
      window.history.replaceState({}, "", "/vm/alice?runtime=studio");
      let release!: (response: Response) => void;
      let requestSignal!: AbortSignal;
      const fetcher = vi.fn<typeof fetch>((_path, options) => {
        requestSignal = options!.signal!;
        return new Promise((resolve) => { release = resolve; });
      });
      vi.stubGlobal("fetch", fetcher);
      const navigate = vi.fn();
      const realCheckout = checkoutActions.openWebAiCreditCheckout;
      vi.spyOn(checkoutActions, "openWebAiCreditCheckout")
        .mockImplementation((input) => realCheckout({ ...input, navigate }));
      const view = render(<AgentSection />);
      const pending = providerControllerState.addCredit!("matrix", "usd_5", crypto.randomUUID())
        .then(() => true, () => false);
      if (change === "unmount") view.unmount();
      else {
        window.history.replaceState({}, "", change === "runtime" ? "/vm/alice?runtime=other" : "/vm/bob?runtime=studio");
        view.rerender(<AgentSection />);
      }
      release(Response.json({ url: "https://checkout.stripe.com/c/pay/cs_previous" }));
      expect({ completed: await pending, aborted: requestSignal.aborted, opens: navigate.mock.calls.length })
        .toEqual({ completed: false, aborted: true, opens: 0 });
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );

  it("checks the live runtime before navigating even before a scope effect commits", async () => {
    let release!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>(() => new Promise((resolve) => { release = resolve; }));
    vi.stubGlobal("fetch", fetcher);
    const navigate = vi.fn();
    const realCheckout = checkoutActions.openWebAiCreditCheckout;
    vi.spyOn(checkoutActions, "openWebAiCreditCheckout")
      .mockImplementation((input) => realCheckout({ ...input, navigate }));
    render(<AgentSection />);
    const pending = providerControllerState.addCredit!("matrix", "usd_5", crypto.randomUUID())
      .then(() => true, () => false);
    window.history.replaceState({}, "", "/?runtime=other");
    release(Response.json({ url: "https://checkout.stripe.com/c/pay/cs_previous" }));
    expect(await pending).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("does not start checkout from a callback whose rendered scope has left", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ url: "https://checkout.stripe.com/c/pay/cs_stale" }));
    vi.stubGlobal("fetch", fetcher);
    const navigate = vi.fn();
    const realCheckout = checkoutActions.openWebAiCreditCheckout;
    vi.spyOn(checkoutActions, "openWebAiCreditCheckout")
      .mockImplementation((input) => realCheckout({ ...input, navigate }));
    const view = render(<AgentSection />);
    const stale = providerControllerState.addCredit!;
    view.unmount();
    await expect(stale("matrix", "usd_5", crypto.randomUUID())).rejects.toThrow("Checkout is unavailable.");
    expect(fetcher).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("opens checkout once while the rendered identity and lifetime are current", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ url: "https://checkout.stripe.com/c/pay/cs_current" }));
    vi.stubGlobal("fetch", fetcher);
    const navigate = vi.fn();
    const realCheckout = checkoutActions.openWebAiCreditCheckout;
    vi.spyOn(checkoutActions, "openWebAiCreditCheckout")
      .mockImplementation((input) => realCheckout({ ...input, navigate }));
    render(<React.StrictMode><AgentSection /></React.StrictMode>);
    await providerControllerState.addCredit!("matrix", "usd_5", crypto.randomUUID());
    expect(fetcher).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledExactlyOnceWith("https://checkout.stripe.com/c/pay/cs_current");
  });
  it("renders the shared provider adapter separately from identity and personality", () => {
    vi.stubGlobal("fetch", vi.fn());
    const onOpenTerminal = vi.fn();
    render(<AgentSection onOpenTerminal={onOpenTerminal} />);

    const heading = screen.getByRole("heading", { name: "Agents & providers" });
    expect(heading).toBeVisible();
    expect(heading.closest("[data-provider-settings-adapter='shared']")).toBeTruthy();
    expect(screen.queryByText("SOUL (Personality)")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Continue in Terminal" }));
    expect(onOpenTerminal).toHaveBeenCalledWith("provider-login");
  });

  it("shows a safe unavailable state when the first provider read fails", () => {
    providerControllerState.snapshot = null;
    providerControllerState.error = "Anthropic secret from /private/owner";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ installed: true, authenticated: false, user: null, ready: false })));

    render(<AgentSection />);

    expect(screen.getByRole("alert")).toHaveTextContent("Provider settings are unavailable");
    expect(screen.queryByText(/Anthropic|secret|\/private\//i)).toBeNull();
  });

  it("opens the newly returned terminal action from Sign in once, without an effect", async () => {
    const onOpenTerminal = vi.fn();
    providerControllerState.mutate.mockImplementation(async (_intent, options) => {
      options.onLoginAction({ kind: "open_terminal", terminalSessionId: "provider-login" });
      return true;
    });
    const view = render(<AgentSection onOpenTerminal={onOpenTerminal} />);
    expect(onOpenTerminal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith("provider-login"));
    view.rerender(<AgentSection onOpenTerminal={onOpenTerminal} />);
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  });

  it("does not open a delayed login action after switching computers", async () => {
    let deliver: (action: unknown) => void = () => {};
    providerControllerState.mutate.mockImplementation(async (_intent, options) => {
      deliver = options.onLoginAction;
      return true;
    });
    const onOpenTerminal = vi.fn();
    render(<AgentSection onOpenTerminal={onOpenTerminal} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    window.history.replaceState({}, "", "/vm/other?runtime=other");
    deliver({ kind: "open_terminal", terminalSessionId: "provider-login" });
    expect(onOpenTerminal).not.toHaveBeenCalled();
  });

  it("persists SOUL to its owner-controlled file", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => (
      String(input).endsWith("/files/system/soul.md")
        ? new Response("Original soul")
        : Response.json({ displayName: "Matrix" })
    ));
    vi.stubGlobal("fetch", fetcher);
    render(<IdentityPersonalitySection />);

    expect(screen.getByRole("heading", { name: "Identity & personality" })).toBeVisible();

    expect(await screen.findByText("Original soul")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Markdown editor" }), {
      target: { value: "Updated soul" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining("/files/system/soul.md"),
      expect.objectContaining({ method: "PUT", body: "Updated soul" }),
    ));
    expect(fetcher.mock.calls.some((call) => String(call[0]).includes("/api/bridge/data"))).toBe(false);
  });
});
