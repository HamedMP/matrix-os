// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({
  TerminalApp: ({ initialSessionId }: { initialSessionId?: string }) => <div data-testid="terminal-app">{initialSessionId}</div>,
}));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => true }));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

const WORKSPACE = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;
const TWO_MINUTES_AGO = new Date(Date.now() - 2 * 60_000 - 5_000).toISOString();

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function routes(overrides: Record<string, (init?: RequestInit) => Response> = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [prefix, respond] of Object.entries(overrides)) if (url.includes(prefix)) return respond(init);
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes("/api/terminal/workspaces")) {
      return json({ workspaces: [{ id: "tws_1", projectId: "matrix-os", tabs: [
        { id: "tt_1", name: "fix-ci", status: "running", revision: 1, agent: { providerId: "claude" }, updatedAt: TWO_MINUTES_AGO },
        { id: "tt_2", name: "dev server", status: "idle", revision: 1 },
      ] }] });
    }
    return json({}, 404);
  });
}

function renderSwitch() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

describe("Web Mobile Studio matches M2.1 (Figma 3215:294)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "studio", selection: "all", filter: "all", openSession: null, openItem: null, classic: false });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows a connected computer's dot as online with its running count", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    renderSwitch();
    expect(await screen.findByRole("button", { name: "Main computer, Online, 1 running" })).toBeInTheDocument();
  });

  it("rows show project and kind, and a time instead of a status word while they run", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    renderSwitch();
    const row = await screen.findByTestId("web-session-row-alice:primary/tws_1:tt_1");
    expect(within(row).getByText("matrix-os · agent")).toBeInTheDocument();
    expect(within(row).getByText("2m")).toBeInTheDocument();
    expect(within(row).queryByText("Working")).toBeNull();
    // Status stays an icon plus a word for assistive tech (MB-F6).
    expect(row).toHaveAccessibleName("fix-ci · claude, Working, matrix-os · agent");
  });

  it("each computer group has Open, which picks that computer", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    renderSwitch();
    fireEvent.click(await screen.findByRole("button", { name: "Open Main computer" }));
    expect(screen.getByRole("button", { name: "Main computer, Online, 1 running" })).toHaveAttribute("aria-pressed", "true");
  });

  it("search narrows the rows by name, agent or project", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    fireEvent.click(screen.getByRole("button", { name: "Search sessions" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search sessions" }), { target: { value: "DEV" } });
    expect(screen.queryByText("fix-ci · claude")).toBeNull();
    expect(screen.getByText("dev server")).toBeInTheDocument();
    // Closing search shows every row again.
    fireEvent.click(screen.getByRole("button", { name: "Close search" }));
    expect(screen.getByText("fix-ci · claude")).toBeInTheDocument();
  });

  it("+ then Terminal starts a terminal on this computer and opens it", async () => {
    const fetchMock = routes({
      "/api/terminal/workspaces/ensure": () => json({ workspace: { id: WORKSPACE } }),
      [`/api/terminal/workspaces/${WORKSPACE}/tabs`]: () => json({ tab: { id: TAB } }),
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    fireEvent.click(await screen.findByRole("radio", { name: "Terminal" }));
    fireEvent.click(screen.getByRole("button", { name: /^Start on / }));
    expect(await screen.findByTestId("terminal-app")).toHaveTextContent(`${WORKSPACE}:${TAB}`);
    const create = fetchMock.mock.calls.find(([url]) => String(url).endsWith(`/api/terminal/workspaces/${WORKSPACE}/tabs`));
    expect(create?.[1]?.method).toBe("POST");
    expect(create?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("says so when a new terminal cannot start, and stays on Studio", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/api/terminal/workspaces/ensure": () => json({ error: "boom /home/x" }, 500) }));
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    fireEvent.click(await screen.findByRole("radio", { name: "Terminal" }));
    fireEvent.click(screen.getByRole("button", { name: /^Start on / }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start a terminal. Try again.");
    expect(screen.queryByTestId("terminal-app")).toBeNull();
  });

  it("titles the open session with its name, not a generic word (copy pass, visual-copy-mobile #3)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/api/auth/computers": () => json({}, 404) }));
    renderSwitch();
    fireEvent.click(await screen.findByText("fix-ci · claude"));
    expect(await screen.findByTestId("terminal-app")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "fix-ci · claude" })).toBeInTheDocument();
    expect(screen.queryByText("Session")).toBeNull();
  });
});
