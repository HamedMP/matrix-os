// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WebMobileStoreMountProps } from "../../shell/src/components/mobile/studio/web-mobile-store-mount.js";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => <div data-testid="terminal-app" /> }));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({
  MobileShell: ({ launchAppPath }: { launchAppPath?: string | null }) => <div data-testid="classic-mobile-shell">{launchAppPath ?? ""}</div>,
}));
vi.mock("../../shell/src/components/mobile/MobileChatApp.js", () => ({ MobileChatApp: () => <div data-testid="mobile-chat-app" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js")>()),
  useWebMobileStudioFlag: () => true,
  useWebMobileStoreFlag: () => mockStoreFlag,
}));
let mockStoreFlag = true;
let mounted: WebMobileStoreMountProps | null = null;
vi.mock("../../shell/src/components/mobile/studio/web-mobile-store-mount.js", () => ({
  WebMobileStoreMount: (props: WebMobileStoreMountProps) => {
    mounted = props;
    return <div data-testid="store-host">{props.baseUrl}</div>;
  },
}));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const routes = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("/api/auth/computers")) {
    return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
  }
  if (url.includes("/api/terminal/workspaces")) return json({ workspaces: [] });
  return json({}, 404);
});

function renderSwitch() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

describe("Web Mobile More → Store mounts the WS-8 host (D32)", () => {
  beforeEach(() => {
    mounted = null;
    mockStoreFlag = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(routes);
    useMobileShellStore.setState({ tab: "more", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("opens the Store for the selected home computer, and Back returns to More", async () => {
    renderSwitch();
    fireEvent.click(await screen.findByRole("button", { name: /^Store/ }));
    expect(await screen.findByTestId("store-host")).toHaveTextContent(/\/vm\/alice$/);
    act(() => mounted!.onBack());
    expect(screen.queryByTestId("store-host")).toBeNull();
    expect(screen.getByRole("button", { name: /^Store/ })).toBeInTheDocument();
  });

  it("Open launches the installed app in the launcher on this computer", async () => {
    renderSwitch();
    fireEvent.click(await screen.findByRole("button", { name: /^Store/ }));
    await screen.findByTestId("store-host");
    act(() => mounted!.onOpenApp("/apps/notes/", "Notes"));
    expect(screen.getByTestId("classic-mobile-shell")).toHaveTextContent("/apps/notes/");
  });

  it("Build it with Matrix opens Chat in place, inside Studio", async () => {
    renderSwitch();
    fireEvent.click(await screen.findByRole("button", { name: /^Store/ }));
    await screen.findByTestId("store-host");
    act(() => mounted!.onBuildWithMatrix("A habit tracker"));
    expect(screen.getByTestId("mobile-chat-app")).toBeInTheDocument();
    expect(screen.queryByTestId("classic-mobile-shell")).toBeNull();
  });

  it("More › Chats opens Chat in place, inside Studio (M5)", async () => {
    renderSwitch();
    fireEvent.click(await screen.findByRole("button", { name: /^Chats/ }));
    expect(screen.getByTestId("mobile-chat-app")).toBeInTheDocument();
    expect(screen.queryByTestId("classic-mobile-shell")).toBeNull();
  });

  it("hides the Store row unless studio_v2_store is on", async () => {
    mockStoreFlag = false;
    renderSwitch();
    expect(await screen.findByRole("heading", { name: "More" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Store/ })).toBeNull();
  });
});
