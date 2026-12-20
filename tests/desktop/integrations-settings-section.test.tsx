// @vitest-environment jsdom

// Component tests for the desktop integrations settings section. The section
// mirrors the shell IntegrationsSection data flow against the gateway proxy
// routes /api/integrations* but stays renderer-only: OAuth consent opens via
// the HTTPS-only shell:open-external bridge and status polls go through the
// typed ApiClient (bearer injected by the trusted core at the network layer).
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IntegrationsSettingsSection,
  useIntegrations,
} from "../../desktop/src/renderer/src/features/integrations";
import { AppError } from "../../desktop/src/shared/app-error";
import { DesktopPreviewSummarySchema } from "../../desktop/src/shared/preview-pair";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import * as providerActions from "../../desktop/src/renderer/src/features/settings/provider-settings-desktop-adapter";
import { advanceRuntimeGeneration } from "../../desktop/src/renderer/src/stores/runtime-generation";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";

const CONN_ID = "7d3f6f1e-2b3c-4a5d-8e9f-0a1b2c3d4e5f";
const NEW_CONN_ID = "8e4a7a2f-3c4d-5b6e-9f0a-1b2c3d4e5f60";

const AVAILABLE = [
  { id: "gmail", name: "Gmail", category: "google", icon: "mail", logoUrl: "https://cdn.test/gmail.png", actions: {} },
  { id: "github", name: "GitHub", category: "developer", icon: "code", logoUrl: "https://cdn.test/github.png", actions: {} },
];

const GMAIL_CONNECTION = {
  id: CONN_ID,
  service: "gmail",
  account_label: "Work",
  account_email: "work@example.com",
  scopes: [],
  status: "active",
  connected_at: "2026-06-01T00:00:00.000Z",
  last_used_at: null,
};

const NEW_GMAIL_CONNECTION = {
  ...GMAIL_CONNECTION,
  id: NEW_CONN_ID,
  account_label: "Personal",
  account_email: "personal@example.com",
};

interface FakeApiOptions {
  available?: unknown;
  connections?: unknown;
  syncServices?: unknown;
  connectUrl?: string;
  gmailOptions?: unknown;
  getError?: (path: string) => Error | null;
  deleteError?: Error;
}

function makeApi(opts: FakeApiOptions = {}) {
  const {
    available = AVAILABLE,
    connections = [GMAIL_CONNECTION],
    syncServices = [GMAIL_CONNECTION],
    connectUrl = "https://pipedream.com/connect?token=abc",
    getError,
    gmailOptions = { methods: ["pipedream"], defaultMethod: "pipedream" },
    deleteError,
  } = opts;
  return {
    baseUrl: "https://app.matrix-os.com",
    forRuntime() { return this; },
    get: vi.fn(async (path: string) => {
      const err = getError?.(path);
      if (err) throw err;
      if (path === "/api/integrations/gmail/connection-options") return gmailOptions;
      if (path === "/api/integrations/available") return available;
      if (path === "/api/integrations") return connections;
      throw new AppError("notFound");
    }),
    post: vi.fn(async (path: string) => {
      if (path === "/api/integrations/connect") return { url: connectUrl, service: "gmail" };
      if (path === "/api/integrations/sync") return { synced: 1, services: syncServices };
      throw new AppError("notFound");
    }),
    delete: vi.fn(async () => {
      if (deleteError) throw deleteError;
      return { ok: true };
    }),
    patch: vi.fn(),
    put: vi.fn(),
    putText: vi.fn(),
    getText: vi.fn(),
    getBlob: vi.fn(),
  } as unknown as ApiClient;
}

describe("desktop integrations settings section", () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
    window.operator = {
      invoke: vi.fn(async channel => channel === "app:get-preview" ? null : { ok: true }),
      on: vi.fn(() => () => undefined),
    };
    useIntegrations.setState(useIntegrations.getInitialState(), true);
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      api: makeApi() as never,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("explains the shared-preview restriction without sending the user to sign in again", async () => {
    const api = makeApi({
      getError: path => path === "/api/integrations"
        ? new AppError("unauthorized", { httpStatus: 403, detail: "preview_integrations_unavailable" })
        : null,
    });
    useConnection.setState({ api });
    render(<IntegrationsSettingsSection />);

    expect(await screen.findByText("App connections are unavailable on this preview computer.")).toBeTruthy();
    expect(screen.queryByText("Your session has expired. Please sign in again.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect GitHub", exact: true })).toBeNull();
  });

  it("completes Matrix Calendar consent using the owner inventory", async () => {
    const platformHost = "https://preview-123.matrix-os.com";
    const url = `${platformHost}/api/integrations/google-workspace/oauth/authorize?state=${"a".repeat(43)}`;
    const available = [{ id: "google_calendar", name: "Google Calendar", category: "google", authType: "oauth" }];
    const api = makeApi({ available, connectUrl: url });
    let authorized = false;
    vi.mocked(api.get).mockImplementation((async (path: string) => {
      if (path === "/api/integrations/available") return available;
      if (path === "/api/integrations") return authorized
        ? [{ ...NEW_GMAIL_CONNECTION, service: "google_calendar", account_email: "calendar@example.test" }]
        : [GMAIL_CONNECTION];
      throw new AppError("notFound");
    }) as typeof api.get);
    useConnection.setState({ api, platformHost });
    render(<IntegrationsSettingsSection pollIntervals={[20, 50, 100]} />);

    fireEvent.click(await screen.findByRole("button", { name: "Connect Google Calendar" }));
    await waitFor(() => expect(window.operator!.invoke).toHaveBeenCalledWith("shell:open-external", { url }));
    authorized = true;
    expect(await screen.findByText("calendar@example.test")).toBeTruthy();
    expect(api.post).not.toHaveBeenCalledWith("/api/integrations/sync", {});
  });

  const previewApiOrigin = "https://cp-deadbeef-g1-api---matrix-platform-preview-example.run.app";
  const previewBrowserOrigin = "https://cp-deadbeef-g1-ui---matrix-platform-preview-example.run.app";
  it.each([
    [previewBrowserOrigin, true],
    [previewApiOrigin, false],
    ["https://unrelated.example.test", false],
  ])("checks the Drive consent URL at %s against the verified preview browser origin", async (launcherOrigin, allowed) => {
    const url = `${launcherOrigin}/api/integrations/google-workspace/oauth/authorize?state=${"a".repeat(43)}`;
    const available = [{ id: "google_drive", name: "Google Drive", category: "google", authType: "oauth" }];
    const api = makeApi({ available, connectUrl: url });
    useConnection.setState({ api, platformHost: previewApiOrigin });
    vi.mocked(window.operator.invoke).mockImplementation(async channel => {
      if (channel === "app:get-preview") return DesktopPreviewSummarySchema.parse({
        role: "owner",
        pr: 3964,
        sourceSha: "a".repeat(40),
        handle: "cp-3964-deadbeef-1-a",
        organizationId: "org_test",
        browserOrigin: previewBrowserOrigin,
      });
      return { ok: true };
    });
    render(<IntegrationsSettingsSection pollIntervals={[20, 50, 100]} />);

    fireEvent.click(await screen.findByRole("button", { name: "Connect Google Drive" }));
    if (allowed) {
      await waitFor(() => expect(window.operator.invoke).toHaveBeenCalledWith("shell:open-external", { url }));
    } else {
      expect(await screen.findByText("Something went wrong. Please try again.")).toBeTruthy();
      expect(window.operator.invoke).not.toHaveBeenCalledWith("shell:open-external", expect.anything());
    }
  });

  it("keeps the catalog entry usable when legacy GitHub is unavailable and scopes setup to the selected computer", async () => {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
    const pendingCatalog = makeApi({ getError: (path) => path.endsWith("/available") ? new AppError("notFound") : null });
    const setupId = "016d31b0-50d7-4dca-ae0d-b6083bdcd219";
    let ready = false;
    const runtime = {
      get: vi.fn(async (path: string) => {
        if (path === `/api/github/setup/${setupId}`) {
          ready = true;
          return { id: setupId, state: "succeeded" };
        }
        if (path === "/api/github/status") return {
          installed: true, authenticated: ready, user: ready ? "octocat" : null,
          gitProtocol: ready ? "ssh" : null, sshStatus: ready ? "verified" : "setup_required",
          commitIdentity: { status: ready ? "ready" : "missing", label: ready ? "Octocat" : null },
          ready,
        };
        throw new AppError("notFound");
      }),
      post: vi.fn(async (path: string) => {
        if (path === "/api/github/setup") return { id: setupId, state: "awaiting_authorization", deviceCode: "ABCD-EFGH" };
        throw new AppError("notFound");
      }),
    };
    const forRuntime = vi.fn(() => runtime);
    vi.spyOn(providerActions, "createDesktopProviderSettingsTransport").mockReturnValue({
      getSnapshot: vi.fn().mockResolvedValue({ access: { mode: "writable" } }),
    } as never);
    useConnection.setState({
      api: { ...pendingCatalog, forRuntime } as never,
      runtimeSlot: "preview",
    });
    render(<IntegrationsSettingsSection />);

    expect(await screen.findByTestId("integration-card-github-developer")).not.toBeNull();
    const connect = await screen.findByRole("button", { name: "Connect GitHub Developer", exact: true });
    await waitFor(() => expect((connect as HTMLButtonElement).disabled).toBe(false));
    expect(forRuntime).toHaveBeenCalledWith("preview");
    expect(runtime.get).toHaveBeenCalledWith("/api/github/status", expect.objectContaining({ cache: "no-store" }));
    fireEvent.click(connect);
    const dialog = within(await screen.findByRole("dialog", { name: "Connect GitHub Developer" }));
    expect(await dialog.findByText("ABCD-EFGH")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Open GitHub" }));
    expect(window.operator?.invoke).toHaveBeenCalledWith("shell:open-external", { url: "https://github.com/login/device" });
    expect(runtime.post).toHaveBeenCalledExactlyOnceWith("/api/github/setup", {}, expect.objectContaining({ cache: "no-store" }));
    expect(await screen.findByLabelText("GitHub Developer ready", {}, { timeout: 3_000 })).toBeTruthy();
    expect(runtime.get).toHaveBeenCalledWith(`/api/github/setup/${setupId}`, expect.objectContaining({ cache: "no-store" }));
    expect(pendingCatalog.post).not.toHaveBeenCalledWith("/api/integrations/connect", expect.anything());
  });

  it("uses the regular catalog card directly beside GitHub", async () => {
    const api = makeApi({
      available: [
        ...["a", "b"].map(id => ({ id, name: id, category: "developer" })),
        ...AVAILABLE,
        { id: "c", name: "c", category: "developer" },
      ],
    });
    useConnection.setState({ api });
    render(<IntegrationsSettingsSection />);

    const github = await screen.findByTestId("integration-card-github");
    const developer = await screen.findByTestId("integration-card-github-developer");
    expect(github.parentElement?.nextElementSibling?.firstElementChild).toBe(developer);
    expect(developer.className).toBe(github.className);
    expect(screen.getByTestId("integration-connect-github-developer").className)
      .toBe(screen.getByTestId("integration-connect-github").className);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search integrations" }), { target: { value: "GitHub Developer" } });
    expect(screen.queryByTestId("integration-card-github")).toBeNull();
    expect(screen.getByTestId("integration-card-github-developer")).toBeTruthy();
  });

  it("puts GitHub Developer disconnect next to account details using the existing account control", async () => {
    const githubConnection = { ...GMAIL_CONNECTION, service: "github", account_label: "Legacy GitHub" };
    const api = makeApi({ connections: [githubConnection] });
    const get = api.get;
    api.get = vi.fn((path) => path === "/api/github/status"
      ? Promise.resolve({
        installed: true, authenticated: true, user: "octocat", gitProtocol: "ssh", sshStatus: "verified",
        commitIdentity: { status: "ready", label: "Octocat" }, ready: true,
      })
      : get(path)) as ApiClient["get"];
    vi.spyOn(providerActions, "createDesktopProviderSettingsTransport").mockReturnValue({
      getSnapshot: vi.fn().mockResolvedValue({ access: { mode: "writable" } }),
    } as never);
    useConnection.setState({ api });
    render(<IntegrationsSettingsSection />);

    const disconnect = await screen.findByRole("button", { name: "Disconnect GitHub Developer" });
    const legacyDisconnect = screen.getByTestId(`integration-disconnect-${CONN_ID}`);
    const details = screen.getByText("octocat · SSH verified · Octocat");
    const cardActions = screen.getByTestId("integration-action-github-developer");
    expect(disconnect.parentElement).toBe(details.parentElement);
    expect(disconnect.className).toBe(legacyDisconnect.className);
    expect(cardActions.contains(disconnect)).toBe(false);
    expect(cardActions.contains(screen.getByLabelText("GitHub Developer ready"))).toBe(true);
  });

  it("renders a loading skeleton while the proxy responds", () => {
    const pending = new Promise<unknown>(() => undefined);
    useConnection.setState({
      api: {
        ...makeApi(),
        get: vi.fn(async () => pending),
      } as never,
    });
    render(<IntegrationsSettingsSection />);
    expect(screen.getByTestId("integrations-loading")).not.toBeNull();
  });

  it("shows each Gmail connection method independently of its label and email", async () => {
    useConnection.setState({ api: makeApi({ connections: [
      { ...GMAIL_CONNECTION, account_label: "Same", connection_method: "matrix" },
      { ...GMAIL_CONNECTION, id: NEW_CONN_ID, account_label: "Same", connection_method: "pipedream" },
    ] }) as never });
    render(<IntegrationsSettingsSection />);
    expect(await screen.findByLabelText("Connection method: Matrix")).toBeTruthy();
    expect(screen.getByLabelText("Connection method: Pipedream")).toBeTruthy();
  });

  it("lists available services with their Pipedream logo and an initial fallback", async () => {
    const { container } = render(<IntegrationsSettingsSection />);
    await waitFor(() => expect(screen.getByText("Gmail")).not.toBeNull());

    expect(screen.getByText("GitHub")).not.toBeNull();
    expect(screen.getByText("google")).not.toBeNull();
    expect(screen.getByTestId("integration-icon-gmail").getAttribute("src"))
      .toBe("https://cdn.test/gmail.png");
    expect(screen.getByTestId("integration-icon-gmail").className).not.toContain("rounded");
    expect(screen.getByTestId("integration-icon-gmail").className).toContain("object-fill");
    expect(screen.getByTestId("integration-icon-gmail-container").className).toContain("rounded");
    expect(screen.getByTestId("integration-icon-github").getAttribute("src"))
      .toBe("https://cdn.test/github.png");
  });

  it("renders the grouped Connect Apps catalog", async () => {
    const api = makeApi({
      available: [
        { id: "github", name: "GitHub", category: "developer", logoUrl: "https://cdn.test/github.png", actions: {} },
        { id: "slack", name: "Slack", category: "communication", logoUrl: "https://cdn.test/slack.png", actions: {} },
        { id: "linear", name: "Linear", category: "project_management", logoUrl: "https://cdn.test/linear.png", actions: {} },
      ],
      connections: [{ ...GMAIL_CONNECTION, service: "slack", account_label: "Slack" }],
    });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);

    await waitFor(() => expect(screen.getByTestId("integrations-grid")).not.toBeNull());

    expect(screen.getByTestId("settings-section-header-title").className).toContain("text-lg");
    expect(screen.getByTestId("settings-section-header-title").className).toContain("font-normal");
    expect(screen.getByTestId("settings-section-header-description").className).toContain("text-sm");
    expect(screen.getByTestId("settings-section-header-description").className).toContain("font-normal");
    expect(screen.queryByText("Connected", { selector: "h4" })).toBeNull();
    expect(screen.queryByText("Available", { selector: "h4" })).toBeNull();
    expect(screen.getByText("Manage repos, issues, and pull requests")).not.toBeNull();
    expect(screen.getByText("Send messages and manage channels")).not.toBeNull();
    expect(screen.getByText("Manage issues, projects & team workflows")).not.toBeNull();
    expect(screen.getByTestId("integration-card-slack").querySelector("p")?.className).toContain("text-md");
    expect(screen.getByText("Send messages and manage channels").className).toContain("text-sm");
    expect(screen.getByTestId("integration-action-slack").getAttribute("data-state")).toBe("connected");
    expect(screen.getByTestId("integration-action-github").getAttribute("data-state")).toBe("available");
    expect(screen.getByTestId("integration-connect-github").className).toContain("rounded-full");
    expect(Array.from(screen.getByTestId("integrations-grid").querySelectorAll("[data-testid^='integration-card-']")).map((card) => card.getAttribute("data-testid"))).toEqual([
      "integration-card-linear",
      "integration-card-slack",
      "integration-card-github",
      "integration-card-github-developer",
    ]);
  });

  it("keeps connected status, add-account, and disconnect as separate controls", async () => {
    const api = makeApi({
      available: [
        { id: "slack", name: "Slack", category: "communication", logoUrl: "https://cdn.test/slack.png", actions: {} },
      ],
      connections: [{ ...GMAIL_CONNECTION, service: "slack", account_label: "Slack" }],
    });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);

    const connectedStatus = await screen.findByTestId("integration-status-slack");
    const addAccount = screen.getByRole("button", { name: "Add another Slack account" });
    const disconnect = screen.getByRole("button", { name: "Disconnect Slack" });

    expect(connectedStatus.contains(addAccount)).toBe(false);
    expect(connectedStatus.contains(disconnect)).toBe(false);
    expect(disconnect.className).not.toContain("absolute");
  });

  it("capitalizes service ids in the connected section when no catalog name exists", async () => {
    useConnection.setState({
      api: makeApi({ available: [], connections: [{ ...GMAIL_CONNECTION, service: "google_calendar" }] }) as never,
    });
    render(<IntegrationsSettingsSection />);

    await waitFor(() => expect(screen.getByText(/Google Calendar/)).not.toBeNull());
  });

  it("shows connected accounts with label, email, and status", async () => {
    render(<IntegrationsSettingsSection />);
    await waitFor(() => expect(screen.getByText("Work")).not.toBeNull());

    expect(screen.getByText("work@example.com")).not.toBeNull();
    expect(screen.getByText("active")).not.toBeNull();
  });

  it("capitalizes raw connection labels in the connected section", async () => {
    useConnection.setState({
      api: makeApi({ connections: [{ ...GMAIL_CONNECTION, account_label: "gmail" }] }) as never,
    });
    render(<IntegrationsSettingsSection />);

    await waitFor(() => expect(screen.getAllByText("Gmail").length).toBeGreaterThan(0));
    expect(screen.queryByText(/^gmail$/)).toBeNull();
  });

  it("renders the shared Refresh recipe in the section header and reloads on click", async () => {
    const api = makeApi();
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);
    await waitFor(() => expect(screen.getByText("Gmail")).not.toBeNull());

    // Same IconButton-with-label recipe as Providers: RefreshCw glyph plus
    // label in a subtle pill, top-right of the section header.
    const refreshButton = screen.getByRole("button", { name: "Refresh" });
    expect(refreshButton.querySelector("svg")).not.toBeNull();

    const getMock = api.get as unknown as ReturnType<typeof vi.fn>;
    const callsBefore = getMock.mock.calls.length;
    fireEvent.click(refreshButton);
    await waitFor(() => expect(getMock.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it("renders the unavailable empty state when the runtime does not expose integrations", async () => {
    useConnection.setState({
      api: makeApi({ getError: () => new AppError("notFound") }) as never,
    });
    render(<IntegrationsSettingsSection />);

    await waitFor(() =>
      expect(screen.getByText("Integrations are unavailable on this runtime.")).not.toBeNull(),
    );
    expect(screen.queryByTestId("integration-card-github")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Connect /i })).toBeNull();
    expect(await screen.findByRole("button", { name: "Retry GitHub Developer status" })).not.toBeNull();
  });

  it("shows a generic offline message with a retry that reloads", async () => {
    let offline = true;
    const api = makeApi({
      getError: () => offline ? new AppError("offline") : null,
    });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);

    await waitFor(() =>
      expect(screen.getByText("Can't reach Matrix OS. Check your connection.")).not.toBeNull(),
    );

    offline = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry", exact: true }));
    await waitFor(() => expect(screen.getByText("Gmail")).not.toBeNull());
  });

  it("renders an empty-catalog state when the proxy has no services", async () => {
    useConnection.setState({
      api: makeApi({ available: [], connections: [] }) as never,
    });
    render(<IntegrationsSettingsSection />);

    await waitFor(() =>
      expect(screen.getByText("No integrations are available yet.")).not.toBeNull(),
    );
  });

  it("connects a service: posts to the proxy, opens the consent URL externally, and polls until connected", async () => {
    const api = makeApi({ syncServices: [GMAIL_CONNECTION, NEW_GMAIL_CONNECTION] });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection pollIntervals={[20, 20, 20, 20, 20]} />);

    await waitFor(() => expect(screen.getByText("GitHub")).not.toBeNull());
    fireEvent.click(screen.getByTestId("integration-connect-gmail"));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/api/integrations/connect", { service: "gmail", connectionMethod: "pipedream" }),
    );
    expect(window.operator.invoke).toHaveBeenCalledWith("shell:open-external", {
      url: "https://pipedream.com/connect?token=abc",
    });

    // The poll syncs until the new account appears, then the section updates.
    await waitFor(() => expect(screen.getByText("Personal")).not.toBeNull(), { timeout: 3000 });
    expect(api.post).toHaveBeenCalledWith("/api/integrations/sync", {});
    expect(screen.queryByText(/waiting for/i)).toBeNull();
  });

  it("lets the user manually confirm with 'I've connected' while waiting", async () => {
    const api = makeApi({ syncServices: [GMAIL_CONNECTION, NEW_GMAIL_CONNECTION] });
    useConnection.setState({ api: api as never });
    // Long poll intervals: only the manual confirm should trigger the sync.
    render(<IntegrationsSettingsSection pollIntervals={[60_000, 60_000]} />);

    await waitFor(() => expect(screen.getByText("GitHub")).not.toBeNull());
    fireEvent.click(screen.getByTestId("integration-connect-gmail"));

    await waitFor(() => expect(screen.getByText(/waiting for/i)).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /I've connected/i }));

    await waitFor(() => expect(screen.getByText("Personal")).not.toBeNull());
    expect(api.post).toHaveBeenCalledWith("/api/integrations/sync", {});
    expect(screen.queryByText(/waiting for/i)).toBeNull();
  });

  it("cancels a pending connect without further syncing", async () => {
    const api = makeApi();
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection pollIntervals={[60_000]} />);

    await waitFor(() => expect(screen.getByText("GitHub")).not.toBeNull());
    fireEvent.click(screen.getByTestId("integration-connect-gmail"));
    await waitFor(() => expect(screen.getByText(/waiting for/i)).not.toBeNull());

    fireEvent.click(screen.getByRole("button", { name: /Cancel/i }));
    expect(screen.queryByText(/waiting for/i)).toBeNull();
    expect(api.post).not.toHaveBeenCalledWith("/api/integrations/sync", {});
  });

  it("keeps manual recovery controls after automatic polling times out", async () => {
    const api = makeApi({ connections: [], syncServices: [] });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection pollIntervals={[1]} />);

    await waitFor(() => expect(screen.getByText("Gmail")).not.toBeNull());
    fireEvent.click(screen.getByTestId("integration-connect-gmail"));

    await waitFor(() =>
      expect(screen.getByText(/Still waiting/i)).not.toBeNull(),
    );
    expect(screen.getByRole("button", { name: /I've connected/i })).not.toBeNull();
    expect(screen.getByRole("button", { name: /Cancel/i })).not.toBeNull();
  });

  it("cancels a scheduled connect poll when the runtime client changes", async () => {
    const previousApi = makeApi({ connections: [], syncServices: [NEW_GMAIL_CONNECTION] });
    const nextApi = makeApi({ connections: [], syncServices: [] });
    useConnection.setState({ api: previousApi as never });
    render(<IntegrationsSettingsSection pollIntervals={[30]} />);

    await waitFor(() => expect(screen.getByText("Gmail")).not.toBeNull());
    fireEvent.click(screen.getByTestId("integration-connect-gmail"));
    await waitFor(() =>
      expect(previousApi.post).toHaveBeenCalledWith("/api/integrations/connect", { service: "gmail", connectionMethod: "pipedream" }),
    );

    await act(async () => {
      advanceRuntimeGeneration();
      useConnection.setState({ api: nextApi as never });
      await new Promise((resolve) => window.setTimeout(resolve, 80));
    });

    expect(previousApi.post).not.toHaveBeenCalledWith("/api/integrations/sync", {});
    expect(screen.queryByText("Personal")).toBeNull();
  });

  it("allows disconnecting a connected account missing from the catalog", async () => {
    const api = makeApi({ available: [] });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);
    await waitFor(() => expect(screen.getByText("Work")).not.toBeNull());
    expect(screen.getByTestId("integration-connect-gmail").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId(`integration-disconnect-${CONN_ID}`).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByTestId(`integration-disconnect-${CONN_ID}`));
    await waitFor(() => expect(screen.getByText(/Disconnect Work\?/)).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^Disconnect$/ }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith(`/api/integrations/${CONN_ID}`));
  });

  it("keeps the existing Gmail reauthorization action when status has expired", async () => {
    const api = makeApi({ connections: [{ ...GMAIL_CONNECTION, status: "expired" }] });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);
    expect(await screen.findByRole("button", { name: "Add another Gmail account" })).toBeTruthy();
  });

  it.each(["retry", "disconnect"])("lets the owner %s pending Discord verification without treating it as connected", async action => {
    const row = { ...GMAIL_CONNECTION, service: "discord", status: "expired", account_email: null, refresh_pending: true };
    const api = makeApi({ available: [{ id: "discord", category: "communication", name: "Discord" }], connections: [row] });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);
    const retry = await screen.findByRole("button", { name: "Retry verification for Work" });
    expect(screen.queryByLabelText("Discord connected")).toBeNull();
    if (action === "disconnect") {
      fireEvent.click(screen.getByTestId(`integration-disconnect-${CONN_ID}`));
      fireEvent.click(await screen.findByRole("button", { name: /^Disconnect$/ }));
      await waitFor(() => expect(api.delete).toHaveBeenCalledWith(`/api/integrations/${CONN_ID}`));
      expect(api.post).not.toHaveBeenCalled();
      return;
    }
    vi.mocked(api.post).mockImplementationOnce(async () => {
      row.status = "active";
      row.refresh_pending = false;
      return { id: row.id, service: "discord", status: "active" };
    });
    fireEvent.click(retry);
    expect(await screen.findByLabelText("Discord connected")).toBeTruthy();
    expect(vi.mocked(api.post).mock.calls.map(([path]) => path)).toEqual([`/api/integrations/${CONN_ID}/refresh`]);
    expect(screen.queryByRole("button", { name: "Retry verification for Work" })).toBeNull();
  });

  it("disconnects an account after confirmation", async () => {
    const api = makeApi();
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);

    await waitFor(() => expect(screen.getByText("Work")).not.toBeNull());
    fireEvent.click(screen.getByTestId(`integration-disconnect-${CONN_ID}`));

    // Confirm dialog first — destructive actions never fire immediately.
    await waitFor(() => expect(screen.getByText(/Disconnect Work\?/)).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^Disconnect$/ }));

    await waitFor(() =>
      expect(api.delete).toHaveBeenCalledWith(`/api/integrations/${CONN_ID}`),
    );
    await waitFor(() => expect(screen.queryByText("Work")).toBeNull());
    expect(screen.queryByText(/Disconnect Work\?/)).toBeNull();
  });

  it("disconnects the selected account when a service has multiple connections", async () => {
    const api = makeApi({ connections: [GMAIL_CONNECTION, NEW_GMAIL_CONNECTION] });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Add another Gmail account" })).not.toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Disconnect Personal" })).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Disconnect Personal" }));
    await waitFor(() => expect(screen.getByText(/Disconnect Personal\?/)).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^Disconnect$/ }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith(`/api/integrations/${NEW_CONN_ID}`));
  });

  it("uses the visible per-account disconnect instead of a hover overlay", async () => {
    const api = makeApi({ connections: [GMAIL_CONNECTION, NEW_GMAIL_CONNECTION] });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Disconnect Personal" })).not.toBeNull());
    expect(screen.getByTestId(`integration-disconnect-${CONN_ID}`).textContent).toBe("Disconnect");
  });

  it("keeps the account and shows generic copy when disconnect fails", async () => {
    const api = makeApi({ deleteError: new AppError("server") });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);

    await waitFor(() => expect(screen.getByText("Work")).not.toBeNull());
    fireEvent.click(screen.getByTestId(`integration-disconnect-${CONN_ID}`));
    await waitFor(() => expect(screen.getByText(/Disconnect Work\?/)).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^Disconnect$/ }));

    await waitFor(() =>
      expect(screen.getByText("Something went wrong. Please try again.")).not.toBeNull(),
    );
    expect(screen.getByText("Work")).not.toBeNull();
  });
  it.each(["matrix", "pipedream"])("sends the selected Gmail %s connection method", async method => {
    const api = makeApi({ gmailOptions: { methods: ["matrix", "pipedream"], defaultMethod: "matrix" } });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection pollIntervals={[60_000]} />);
    fireEvent.click(await screen.findByTestId("integration-connect-gmail"));
    fireEvent.click(await screen.findByRole("button", { name: method === "matrix" ? "Connect with Matrix (internal preview)" : "Connect with Pipedream" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/integrations/connect", { service: "gmail", connectionMethod: method }));
  });
  it("cancels Gmail method choice without external consent", async () => {
    const api = makeApi({ gmailOptions: { methods: ["matrix", "pipedream"], defaultMethod: "matrix" } });
    useConnection.setState({ api: api as never });
    render(<IntegrationsSettingsSection />);
    fireEvent.click(await screen.findByTestId("integration-connect-gmail"));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(api.post).not.toHaveBeenCalled();
    expect(window.operator.invoke).not.toHaveBeenCalled();
  });

});
