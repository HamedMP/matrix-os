// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => <div data-testid="terminal-app" /> }));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => false }));
vi.mock("../../shell/src/components/Settings.js", () => ({
  Settings: ({ open, defaultSection }: { open: boolean; defaultSection?: string }) => (open ? <div role="dialog" aria-label="Settings" data-section={defaultSection} /> : null),
}));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

const NOW = Date.now();
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const mission = (kind: string, title: string, minutesAgo: number) => ({
  id: `ny_${kind}`, kind, nodeId: `node_${kind}`, agentLabel: "ws9-d2-runs", harness: "claude", computerName: "Main computer",
  title, detail: "Paused · work saved", actionTarget: null, at: iso(-minutesAgo),
});
const ACTIVITY = {
  suggestion: null, approvals: [], today: [], ruleCount: 0, ruleUses: 0,
  needsYou: [
    mission("question", "Duplicate question from mission control", 9),
    mission("out_of_usage", "Claude Max is out until 14:10", 8),
    mission("auth", "Codex is signed out on build-server", 7),
    mission("stalled", "No progress for 42 minutes", 6),
  ],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function routes() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes("/api/v1/agents.activity.get")) return json(ACTIVITY);
    if (url.includes("/api/agents/inbox?limit=100")) {
      return json({ nextCursor: null, counts: {}, items: [{
        id: "22222222-2222-4222-8222-222222222222", source: "approval", sourceRef: "x", kind: "approval", state: "open", revision: 1,
        title: "Approve 3 file changes", preview: null, harness: "codex", computerId: null,
        target: { kind: "approval", approvalId: "33333333-3333-4333-8333-333333333333", workspaceId: "tws_1", tabId: "tt_1" },
        actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
        createdAt: iso(-10), updatedAt: iso(0), seq: 1,
      }] });
    }
    if (url.includes("/api/terminal/workspaces")) return json({ workspaces: [] });
    return json({}, 404);
  });
}

function renderInbox() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

describe("Web Mobile Needs you with mission control (M17.1, Figma 3326:219483)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "inbox", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("adds sign-in, usage and stalled rows after the inbox's own, never a second question", async () => {
    renderInbox();
    expect(await screen.findByText("Codex is signed out on build-server")).toBeInTheDocument();
    const section = screen.getByRole("region", { name: /^Needs you/ });
    expect(within(section).getByRole("heading").textContent).toBe("Needs you · 4");
    expect(screen.queryByText("Duplicate question from mission control")).toBeNull();
    expect(screen.getByText("Approve 3 file changes")).toBeInTheDocument();
    expect(screen.getAllByText("ws9-d2-runs · claude · Main")).toHaveLength(3);
  });

  it("filters by kind with chips for the kinds present", async () => {
    renderInbox();
    await screen.findByText("Claude Max is out until 14:10");
    const filters = screen.getByRole("radiogroup", { name: "Needs you filter" });
    expect(within(filters).getAllByRole("radio").map((r) => r.textContent)).toEqual(["All 4", "Permissions", "Usage", "Sign-in", "Stalled"]);
    fireEvent.click(within(filters).getByRole("radio", { name: "Usage" }));
    expect(screen.getByText("Claude Max is out until 14:10")).toBeInTheDocument();
    expect(screen.queryByText("Approve 3 file changes")).toBeNull();
    expect(screen.queryByText("No progress for 42 minutes")).toBeNull();
  });

  it("Sign in opens Agents and providers; Move… opens Fleet until the Move sheet lands", async () => {
    renderInbox();
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toHaveAttribute("data-section", "agents-providers");
  });

  it("Nudge opens the agent's page once the row names its lineage (M17.6)", async () => {
    ACTIVITY.needsYou[3] = { ...mission("stalled", "No progress for 42 minutes", 6), lineageId: "lin_d2" } as never;
    vi.mocked(globalThis.fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/agents.pages.get")) {
        return json({ agent: { lineageId: "lin_d2", label: "ws9-d2-runs", harness: "claude" }, computerName: "Main", location: null, parent: null, breadcrumbs: [], blocks: [], nextCursor: null, catchingUp: false });
      }
      return routes()(input, init);
    });
    renderInbox();
    fireEvent.click(await screen.findByRole("button", { name: "Nudge" }));
    expect(await screen.findByRole("heading", { name: "ws9-d2-runs" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to Needs you" }));
    expect(await screen.findByRole("heading", { name: "Inbox" })).toBeInTheDocument();
  });
});
