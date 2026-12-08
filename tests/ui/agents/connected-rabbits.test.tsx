// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsWindow } from "../../../shell/src/components/agents/AgentsWindow";

const flags = vi.hoisted(() => ({ rabbits: true }));
vi.mock("../../../shell/src/components/studio/use-shell-studio-flags", () => ({
  useShellFlagLookup: () => (flag: string) => flag === "studio_v2_rabbits" && flags.rabbits,
}));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://matrix.test" }));
vi.mock("@/lib/terminal-session-open", () => ({ openTerminalSession: vi.fn() }));
vi.mock("../../../shell/src/components/agents/shared", async () => {
  const { createAgentsInboxStore } = await import("../../../packages/ui/src/agents/inbox-store");
  const store = createAgentsInboxStore({ computers: [] });
  return { webAgentsInbox: { store: () => store } };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  flags.rabbits = true;
});

it("uses the Web Rabbits inventory once for the Agents badge and embedded gallery", async () => {
  const now = "2026-12-08T10:00:00Z";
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
  render(<AgentsWindow />);
  const tab = await screen.findByRole("tab", { name: "Rabbits 1" });
  fireEvent.click(tab);
  expect(tab).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeVisible();
  expect(screen.queryByRole("navigation", { name: "Rabbits" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: /Activity/ }));
  fireEvent.click(tab);
  expect(await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeVisible();
  expect(reads.filter((path) => path === "/api/rabbits")).toHaveLength(1);
});

it("leaves the Rabbits inventory idle while the producer feature is off", () => {
  flags.rabbits = false;
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(<AgentsWindow />);
  expect(screen.queryByRole("tab", { name: /Rabbits/ })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
