// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, userId: null, sessionId: null }) }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gateway.test" }));
vi.mock("@/lib/self-host-mode", () => ({ isSelfHostedRuntime: () => false }));

afterEach(cleanup);

// Lead 3g.2 (QA 3835b447f6): Studio's AI usage page showed a legacy "Chat usage requires a signed-in Matrix account…"
// block that isn't in the frame. On that page the panel shows only when it can work; the classic Agents section keeps
// its explanation. Fault: an unavailable notice cluttering the Studio page.
it("hides the unavailable Chat usage notice where asked, and keeps it elsewhere", async () => {
  const { WebChatUsageSettings } = await import("../../shell/src/components/settings/sections/ChatUsageSettings");
  const studio = render(<WebChatUsageSettings hideWhenUnavailable />);
  expect(screen.queryByText(/Chat usage requires a signed-in Matrix account/)).toBeNull();
  studio.unmount();
  render(<WebChatUsageSettings />);
  expect(screen.getByText(/Chat usage requires a signed-in Matrix account/)).toBeTruthy();
});
