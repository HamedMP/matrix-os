// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// t14m/t1jb 5.5 (WS-5 4a589325ac): the switching choices are live on Web as on Electron, per harness (Claude's
// same-model switch is Not available yet). Fault: one host left on Coming soon.
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "https://computer.example" }));
vi.mock("@/stores/chat-context", () => ({ useChatContext: () => null }));
vi.mock("../../shell/src/components/settings/sections/SettingsComputerBoundary", () => ({ useSettingsComputer: () => null }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("offers the live switching choices on Web", async () => {
  const pool = { harness: "claude", revision: 1, members: [], onLimit: "ask", autoContinue: false, midTaskAutoSwitch: false };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/candidates") ? { candidates: [] } : pool)));
  const { AccountPoolSection } = await import("../../shell/src/components/settings/sections/AccountPoolSection");
  render(<AccountPoolSection />);
  const group = await screen.findByRole("radiogroup", { name: "When a limit is hit mid-task" });
  expect(within(group).getByRole("radio", { name: "Switch agent with a handoff" }).hasAttribute("disabled")).toBe(false);
  expect(within(group).getByRole("radio", { name: "Switch account, same model" }).hasAttribute("disabled")).toBe(true);
  expect(group.textContent).toContain("Not available yet");
});
