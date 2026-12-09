// @vitest-environment jsdom
// Outcome: Web Studio Settings › AI usage shows usage (or its empty state) even while Clerk is still loading or
// unavailable; the owner only unlocks the backup-export fallback. Fault: the page rendered nothing until Clerk
// loaded, so the dev build (no Clerk) and slow sign-in showed a blank page.
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({ useUser: () => ({ user: null, isLoaded: false }) }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gateway.test" }));
vi.mock("@/lib/self-host-mode", () => ({ isSelfHostedRuntime: () => false }));
const owners: Array<string | null> = [];
vi.mock("../../shell/src/components/settings/sections/AiUsageSection", () => ({
  useShellUsageLoader: (owner: string | null) => {
    owners.push(owner);
    return async () => ({ version: 1, events: [], issues: 0 });
  },
}));
vi.mock("../../shell/src/components/settings/sections/ChatUsageSettings", () => ({ WebChatUsageSettings: () => null }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("renders AI usage before Clerk loads", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  const { AiUsageStudioPage } = await import("../../shell/src/components/settings/sections/AiUsageStudioPage");
  render(<AiUsageStudioPage />);
  expect(await screen.findByText("No AI usage yet")).toBeTruthy();
  expect(owners.at(-1)).toBeNull();
});
