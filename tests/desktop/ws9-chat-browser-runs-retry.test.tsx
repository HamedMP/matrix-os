// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CanonicalChatSummary } from "@matrix-os/contracts";
import type { ChatAgentClient } from "@matrix-os/ui";
import { bindBrowserRunsClient, createBrowserRunsFixtureClient } from "../../packages/ui/src/browser-runs/index.js";

vi.mock("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", async (original) => ({
  ...await original<typeof import("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags")>(),
  useDesktopFlagLookup: () => () => true,
}));
// The gateway binding needs a signed-in computer; the fixture client stands in for it below.
vi.mock("../../desktop/src/renderer/src/features/chat/use-browser-runs-binding", () => ({ useBrowserRunsBinding: () => undefined }));
const { SourceChatRoutines } = await import("../../desktop/src/renderer/src/features/chat/SourceChatRoutines");

let unbind = () => {};
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  unbind = bindBrowserRunsClient(createBrowserRunsFixtureClient({ now: () => new Date("2026-12-09T10:00:00.000Z") }));
});
afterEach(() => { cleanup(); unbind(); vi.unstubAllGlobals(); });

// #28f 84.7 (t1jb): Electron's failed card had no Retry; it re-runs the run's Chat turn through the Chat's retry.
it("offers Retry on a failed run in an Electron Chat and re-runs its turn", async () => {
  const routineOrigin = { get: vi.fn().mockResolvedValue({ sourceChatId: "chat-expenses", pending: [], deliveries: [], history: [], hasMore: false, deliveryPending: false }), resolve: vi.fn() };
  const client = { bots: { routineOrigin } } as unknown as ChatAgentClient;
  const chat = { id: "chat-expenses", ownerScope: { type: "personal", ownerId: "owner" }, lifecycle: "active" } as CanonicalChatSummary;
  const start = vi.fn(async () => true);
  const browserRetry = { target: { chatId: chat.id, turnId: "cturn_expenses", runId: "turn-6", busy: false }, start };
  render(<SourceChatRoutines client={client} chat={chat} ordinary revision={0} turns={[]} callbacks={{ copyText: vi.fn() }} showPlanMode browserRetry={browserRetry} />);
  const cards = await screen.findAllByTestId("browser-run-card");
  expect(screen.getByRole("status", { name: "Plan mode" })).toBeTruthy();
  fireEvent.click(within(cards[0]!).getByRole("button", { name: "Retry" }));
  expect(start).toHaveBeenCalledWith("cturn_expenses");
});
