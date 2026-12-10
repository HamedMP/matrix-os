// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => <div data-testid="terminal-app" /> }));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => false }));
vi.mock("../../shell/src/components/mobile/studio/PairComputer.js", () => ({
  PairComputer: ({ onBack }: { onBack: () => void }) => <button type="button" data-testid="pair-computer" onClick={onBack}>Pairing</button>,
}));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderWithNoComputers() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/auth/computers")) return json({ items: [], hasMore: false, limit: 20, selectedSlot: null });
    return json({}, 404);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

describe("Web Mobile M1.5 Where should agents run? (Figma 3221:5714, own compute first)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "studio", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("offers your own computer through matrix-node and never a cloud computer", async () => {
    renderWithNoComputers();
    expect(await screen.findByRole("heading", { name: "Where should agents run?" })).toBeInTheDocument();
    expect(screen.getByText("Use your own computer")).toBeInTheDocument();
    expect(screen.getByText("On that computer, install matrix-node and run matrix-node pair. Then scan or type its code here.")).toBeInTheDocument();
    expect(screen.queryByText(/cloud/i)).toBeNull();
    expect(screen.queryByText(/free Matrix computer/i)).toBeNull();
  });

  it("Add a computer opens pairing in place, and Back returns to Studio", async () => {
    renderWithNoComputers();
    fireEvent.click(await screen.findByRole("button", { name: "Add a computer" }));
    fireEvent.click(screen.getByTestId("pair-computer"));
    expect(await screen.findByRole("heading", { name: "Where should agents run?" })).toBeInTheDocument();
  });
});
