// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import DesktopMatrixAgentHost from "../../../desktop/src/renderer/src/features/matrix-agent/DesktopMatrixAgentHost";
import { useConnection } from "../../../desktop/src/renderer/src/stores/connection";

vi.mock("@matrix-os/ui/matrix-agent", () => ({
  MatrixAgentOverlay: ({ onboardingContent }: { onboardingContent?: React.ReactNode }) => <div data-testid="agent-overlay">{onboardingContent}</div>,
  MinimizedRabbit: () => <div data-testid="minimized-rabbit" />,
  matrixAgentStore: { reset: vi.fn() },
  overlayTalkAction: () => undefined,
  useMatrixAgent: () => false,
  useMatrixAgentInboxFeed: vi.fn(),
}));
vi.mock("@matrix-os/ui/voice", () => ({
  talkStore: { dispatch: vi.fn() },
  useTalk: () => false,
  useActiveTalkController: () => null,
  useTalkNotice: () => undefined,
}));
vi.mock("../../../desktop/src/renderer/src/features/voice/DesktopTalkLayer", () => ({ default: () => <div data-testid="talk-layer" /> }));
vi.mock("../../../desktop/src/renderer/src/features/matrix-agent/use-desktop-matrix-agent-enabled", () => ({ useDesktopMatrixAgentEnabled: () => true }));
vi.mock("../../../desktop/src/renderer/src/features/matrix-agent/desktop-matrix-agent-port", () => ({ desktopMatrixAgentPort: {} }));
vi.mock("../../../desktop/src/renderer/src/features/settings/open-provider-settings", () => ({ openProviderSettings: vi.fn() }));
vi.mock("../../../desktop/src/renderer/src/lib/project-chat", () => ({ openCodingAgentThread: vi.fn() }));
vi.mock("../../../desktop/src/renderer/src/features/mission-control/navigation-roots", () => ({ openTerminalSession: vi.fn() }));
vi.mock("../../../desktop/src/renderer/src/stores/native-desktop-mode", () => ({ useNativeDesktopMode: () => "desktop" }));
vi.mock("../../../desktop/src/renderer/src/stores/terminal-agent-events", () => ({ useTerminalAgentEvents: () => [] }));
vi.mock("../../../desktop/src/renderer/src/stores/ui", () => ({ useUi: {} }));

afterEach(() => {
  cleanup();
  useConnection.setState(useConnection.getInitialState(), true);
});

it("keeps the overlay and Talk mounted while Studio hides the floating rabbit", () => {
  useConnection.setState({ authGeneration: 1, runtimeSlot: "local" });
  const { rerender } = render(<DesktopMatrixAgentHost />);
  expect(screen.getByTestId("minimized-rabbit")).toBeInTheDocument();
  const overlay = screen.getByTestId("agent-overlay");
  const talk = screen.getByTestId("talk-layer");

  rerender(<DesktopMatrixAgentHost showMinimizedRabbit={false} onboardingContent={<button>Continue setup</button>} />);
  expect(screen.queryByTestId("minimized-rabbit")).toBeNull();
  expect(screen.getByTestId("agent-overlay")).toBe(overlay);
  expect(overlay).toContainElement(screen.getByRole("button", { name: "Continue setup" }));
  expect(screen.getByTestId("talk-layer")).toBe(talk);

  rerender(<DesktopMatrixAgentHost />);
  expect(screen.getByTestId("minimized-rabbit")).toBeInTheDocument();
});
