// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentsWindow } from "../../../shell/src/components/agents/AgentsWindow";
import AgentsTab from "../../../desktop/src/renderer/src/features/agents/AgentsTab";
import { createApiClient } from "../../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../../desktop/src/renderer/src/stores/connection";
import { createRabbitPublicApiHarness, OWNER } from "../../gateway/rabbits/support";

const fetchGateway = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
  // The Web SDK binds fetch once for the signed-in document.
  fetchGateway.mockReset();
  vi.stubGlobal("fetch", fetchGateway);
});

const flags = vi.hoisted(() => ({ rabbits: true }));
vi.mock("../../../shell/src/components/studio/use-shell-studio-flags", () => ({
  useShellFlagLookup: () => (flag: string) => flag === "studio_v2_rabbits" && flags.rabbits,
}));
vi.mock("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({
  useDesktopFlagLookup: () => (flag: string) => flag === "studio_v2_rabbits" && flags.rabbits,
}));
vi.mock("../../../desktop/src/renderer/src/features/mission-control/navigation-roots", () => ({ openTerminalSession: vi.fn() }));
vi.mock("../../../desktop/src/renderer/src/features/agents/shared", async () => {
  const { createAgentsInboxStore } = await import("../../../packages/ui/src/agents/inbox-store");
  const store = createAgentsInboxStore({ computers: [] });
  return { desktopAgentsSource: { getGeneration: () => 0, subscribe: () => () => {} }, desktopAgentsInbox: { store: () => store } };
});
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://matrix.test" }));
vi.mock("@/lib/terminal-session-open", () => ({ openTerminalSession: vi.fn() }));
vi.mock("../../../shell/src/components/agents/shared", async () => {
  const { createAgentsInboxStore } = await import("../../../packages/ui/src/agents/inbox-store");
  const store = createAgentsInboxStore({ computers: [] });
  return { webAgentsSource: { getGeneration: () => 0, subscribe: () => () => {} }, webAgentsInbox: { store: () => store } };
});

afterEach(() => {
  cleanup();
  useConnection.setState(useConnection.getInitialState());
  vi.unstubAllGlobals();
  flags.rabbits = true;
});

const hosts = ["Web", "Electron"] as const;
function renderHost(host: typeof hosts[number]) {
  if (host === "Web") return render(<AgentsWindow />);
  const api = createApiClient({ baseUrl: "http://matrix.test", getRuntimeSlot: () => "primary" });
  useConnection.setState({ status: "signed-in", userId: "user_1", platformHost: "http://matrix.test", runtimeSlot: "primary", authGeneration: 1, api });
  return render(<AgentsTab />);
}

it.each(hosts)("uses one %s inventory for the badge and embedded gallery", async (host) => {
  const gateway = await createRabbitPublicApiHarness();
  try {
    await gateway.createAgent(OWNER, "Pixel", 1);
    fetchGateway.mockImplementation(async (input, init) => gateway.request(new URL(input, window.location.origin).pathname, init));
    renderHost(host);
    const tab = await screen.findByRole("tab", { name: "Rabbits 2" });
    fireEvent.click(tab);
    expect(tab).toHaveAttribute("aria-selected", "true");
    const card = await screen.findByRole("button", { name: /^Pixel,/ });
    expect(card).toBeVisible();
    expect(card.closest("[data-rabbits-studio]")).not.toBeNull();
    expect(screen.queryByRole("navigation", { name: "Rabbits" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /Activity/ }));
    fireEvent.click(tab);
    expect(await screen.findByRole("button", { name: /^Pixel,/ })).toBeVisible();
    const reads = fetchGateway.mock.calls.filter(([input]) => new URL(input, window.location.origin).pathname === "/api/v1/rabbits.list");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.[1]?.method).toBe("POST");
  } finally {
    cleanup();
    await gateway.close();
  }
});

it.each(hosts)("keeps %s Rabbits selected through failure, Retry and confirmed empty", async (host) => {
  let listReads = 0;
  fetchGateway.mockImplementation(async url => {
    const path = new URL(url, window.location.origin).pathname;
    if (path === "/api/v1/rabbits.warrens.list") return Response.json({ ok: true, result: { warrens: [] } });
    if (path === "/api/v1/rabbits.templates.list") return Response.json({ ok: true, result: { templates: [] } });
    if (path !== "/api/v1/rabbits.list") throw new Error("Unexpected inventory request");
    listReads += 1;
    if (listReads === 1) return Response.json({ ok: false, error: { code: "unavailable" } }, { status: 503 });
    return Response.json({ ok: true, result: { rabbits: [], nextCursor: null, asOf: new Date().toISOString() } });
  });
  renderHost(host);
  fireEvent.click(screen.getByRole("tab", { name: "Rabbits" }));
  const failure = await screen.findByText("Rabbits couldn't load.");
  expect(screen.getByRole("tab", { name: "Rabbits" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("tab", { name: "Rabbits 0" })).toBeNull();
  fireEvent.click(within(failure.parentElement!).getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("tab", { name: "Rabbits 0" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByText("Rabbits couldn't load.")).toBeNull();
  expect(screen.getByText("0 rabbits")).toBeVisible();
  expect(listReads).toBe(2);
});

it.each(hosts)("leaves the %s Rabbits inventory idle while the producer feature is off", (host) => {
  flags.rabbits = false;
  renderHost(host);
  expect(screen.queryByRole("tab", { name: /Rabbits/ })).toBeNull();
  expect(fetchGateway).not.toHaveBeenCalled();
});
