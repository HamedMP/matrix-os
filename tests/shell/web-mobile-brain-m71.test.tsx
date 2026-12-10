// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localStamp } from "../../packages/contracts/src/mobile.js";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => <div data-testid="terminal-app" /> }));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => false }));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const today = localStamp(new Date()).localDate;

function routes(daily: () => Response) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes(`/api/brain/daily/${today}`)) return daily();
    if (url.includes("/api/terminal/workspaces")) return json({ workspaces: [] });
    return json({}, 404);
  });
}

function renderBrain() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

describe("Web Mobile Brain Today card (M7.1, Figma 3226:7639)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "brain", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows today's note captures newest first, like Native", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(() => json({
      date: today, path: `daily/${today}.md`, note: { content: "" },
      captured: [
        { id: "c1", text: "Send the Acme proposal", createdAt: "2026-12-08T08:00:00.000Z" },
        { id: "c2", text: "Gym 18:30", createdAt: "2026-12-08T09:00:00.000Z" },
      ],
    })));
    renderBrain();
    const card = await screen.findByRole("region", { name: /^Today/ });
    expect(within(card).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Gym 18:30", "Send the Acme proposal"]);
  });

  it("says when today's note is empty, and stays quiet when the computer has no daily note yet", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(() => json({ date: today, path: "p", note: null, captured: [] })));
    renderBrain();
    expect(await screen.findByText("Nothing in today's note yet.")).toBeInTheDocument();
    cleanup();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(() => json({}, 404)));
    renderBrain();
    await screen.findByRole("textbox", { name: "Ask your brain" });
    expect(screen.queryByRole("region", { name: /^Today/ })).toBeNull();
  });
});
