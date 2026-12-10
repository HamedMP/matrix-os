// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HOLD_TO_TALK_MS, matrixAgentStore } from "@matrix-os/ui/matrix-agent";
import { ShellMobileMatrixAgent } from "../../../shell/src/components/matrix-agent/ShellMobileMatrixAgent";
import { WebMobileOverlays } from "../../../shell/src/components/mobile/studio/web-mobile-overlays";
import { ChatProvider } from "../../../shell/src/stores/chat-context";
import type { ChatState } from "../../../shell/src/hooks/useChatState";

const voice = vi.hoisted(() => ({ enabled: true, hold: vi.fn(), release: vi.fn() }));
vi.mock("@matrix-os/ui/voice", async original => ({
  ...await original<typeof import("@matrix-os/ui/voice")>(),
  useActiveTalkController: () => voice,
}));
vi.mock("../../../shell/src/components/matrix-agent/shell-matrix-agent-feed", () => ({ useShellMatrixAgentFeed: vi.fn() }));
vi.mock("../../../shell/src/components/matrix-agent/use-shell-matrix-agent-enabled", () => ({ useShellMatrixAgentEnabled: () => voice.enabled }));

const chat = { messages: [], requestComposerDraft: vi.fn() } as unknown as ChatState;

beforeEach(() => {
  matrixAgentStore.reset();
  voice.enabled = true;
  voice.hold.mockClear();
  voice.release.mockClear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps the Web Mobile tab screens free of the floating rabbit and can still open the agent sheet", () => {
  const openChat = vi.fn();
  render(<ChatProvider value={chat}><WebMobileOverlays openChat={openChat} /></ChatProvider>);

  expect(screen.queryByTestId("mobile-rabbit")).toBeNull();
  act(() => matrixAgentStore.open({ surface: "overlay" }));
  const sheet = screen.getByRole("dialog", { name: "Matrix" });
  fireEvent.click(within(sheet).getByRole("button", { name: "Open in Chat" }));
  expect(openChat).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog", { name: "Matrix" })).toBeNull();
  expect(screen.queryByTestId("mobile-rabbit")).toBeNull();
});

it("keeps the existing classic mobile hold-to-Talk entry", () => {
  vi.useFakeTimers();
  render(<ShellMobileMatrixAgent chat={chat} openChat={vi.fn()} />);
  const rabbit = screen.getByTestId("mobile-rabbit");
  fireEvent.pointerDown(rabbit, { pointerId: 1 });
  act(() => { vi.advanceTimersByTime(HOLD_TO_TALK_MS + 1); });
  expect(voice.hold).toHaveBeenCalledOnce();
  fireEvent.pointerUp(rabbit, { pointerId: 1 });
  expect(voice.release).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog", { name: "Matrix" })).toBeNull();
});
