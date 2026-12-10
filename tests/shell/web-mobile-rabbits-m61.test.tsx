// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => <div data-testid="terminal-app" /> }));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({
  MobileShell: ({ launchAppPath }: { launchAppPath?: string | null }) => <div data-testid="classic-mobile-shell">{launchAppPath ?? ""}</div>,
}));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => false }));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const rabbit = (over: Record<string, unknown>) => ({
  rabbitId: "rb_1", handle: "pixel", name: "Pixel", career: "Frontend engineer", status: { state: "working", asOf: "2026-12-08T02:00:00.000Z" },
  home: { computerId: null, label: "Main Computer" }, today: { kind: "usd", microUsd: 1_200_000 }, revision: 1, ...over,
});

function routes(rabbits: unknown[]) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes("/api/rabbits")) return json({ rabbits, nextCursor: null });
    if (url.includes("/api/terminal/workspaces")) return json({ workspaces: [] });
    return json({}, 404);
  });
}

function renderRabbits() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

describe("Web Mobile Rabbits gallery matches M6.1 (Figma 3224:6901)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "rabbits", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows a card per rabbit with its spend, role and computer, and a status pill; needs-you first", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes([
      rabbit({}),
      rabbit({ rabbitId: "rb_2", handle: "the-rabbit", name: "The rabbit", career: "Your assistant", status: { state: "needs_you", asOf: "2026-12-08T02:00:00.000Z" }, today: { kind: "usd", microUsd: 400_000 } }),
    ]));
    renderRabbits();
    const cards = await screen.findAllByTestId(/^web-rabbit-card-/);
    expect(cards.map((card) => within(card).getByRole("heading").textContent)).toEqual(["The rabbit", "Pixel"]);
    const pixel = cards[1]!;
    expect(within(pixel).getByText("$1.20")).toBeInTheDocument();
    expect(within(pixel).getByText("Frontend engineer · Main computer")).toBeInTheDocument();
    expect(within(pixel).getByText("Working")).toBeInTheDocument();
    expect(screen.getByText("2 rabbits · 1 working · 1 needs you · $1.60 today")).toBeInTheDocument();
    expect(screen.getByText("Your rabbits · 2")).toBeInTheDocument();
  });

  it("an empty gallery explains rabbits and where to hatch one (M6.6)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes([]));
    renderRabbits();
    expect(await screen.findByText("Hatch your first rabbit")).toBeInTheDocument();
    expect(screen.getByText(/Hatch an agent that works in the background/)).toBeInTheDocument();
  });

  it("opens Studio from the empty state to hatch on this computer", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes([]));
    renderRabbits();
    fireEvent.click(await screen.findByRole("button", { name: "Hatch a rabbit" }));
    // WS-6's Rabbits built-in (with Hatch) in the launcher on this computer.
    expect(screen.getByTestId("classic-mobile-shell")).toHaveTextContent("__rabbits__");
  });
});
