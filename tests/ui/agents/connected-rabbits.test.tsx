// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsWindow } from "../../../shell/src/components/agents/AgentsWindow";
import AgentsTab from "../../../desktop/src/renderer/src/features/agents/AgentsTab";
import { createApiClient } from "../../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../../desktop/src/renderer/src/stores/connection";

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
  const now = new Date().toISOString();
  const reads: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const path = new URL(input).pathname;
    reads.push(path);
    if (path === "/api/rabbits/warrens") return Response.json({ warrens: [] });
    if (path !== "/api/rabbits") throw new Error("Unexpected inventory request");
    return Response.json({ nextCursor: null, asOf: now, rabbits: [{
      rabbitId: "bot_0123456789abcdef", handle: "pixel", name: "Pixel", career: "Assistant", isMatrixRabbit: false, scope: "personal",
      look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state: "idle", asOf: now },
      home: { computerId: null, label: "Main", kind: "matrix" }, today: { kind: "unknown" }, revision: 1, createdAt: now, updatedAt: now,
    }] });
  });
  renderHost(host);
  const tab = await screen.findByRole("tab", { name: "Rabbits 1" });
  fireEvent.click(tab);
  expect(tab).toHaveAttribute("aria-selected", "true");
  const card = await screen.findByRole("button", { name: /^Pixel, Assistant, Idle/ });
  expect(card).toBeVisible();
  expect(card.closest("[data-rabbits-studio]")).not.toBeNull();
  expect(screen.queryByRole("navigation", { name: "Rabbits" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: /Activity/ }));
  fireEvent.click(tab);
  expect(await screen.findByRole("button", { name: /^Pixel, Assistant, Idle/ })).toBeVisible();
  expect(reads.filter((path) => path === "/api/rabbits")).toHaveLength(1);
});

it.each(hosts)("keeps %s Rabbits selected through failure, Retry and confirmed empty", async (host) => {
  let listReads = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/api/rabbits/warrens") return Response.json({ warrens: [] });
    if (path !== "/api/rabbits") throw new Error("Unexpected inventory request");
    listReads += 1;
    if (listReads === 1) return Response.json({}, { status: 503 });
    return Response.json({ rabbits: [], nextCursor: null, asOf: new Date().toISOString() });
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
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  renderHost(host);
  expect(screen.queryByRole("tab", { name: /Rabbits/ })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
