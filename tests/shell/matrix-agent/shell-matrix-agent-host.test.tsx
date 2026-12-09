// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatState } from "../../../shell/src/hooks/useChatState";
import { ShellMatrixAgentHost } from "../../../shell/src/components/matrix-agent/ShellMatrixAgentHost";

vi.mock("@matrix-os/ui/matrix-agent", () => ({
  MatrixAgentOverlay: ({ onboardingContent }: { onboardingContent?: React.ReactNode }) => <div data-testid="agent-overlay">{onboardingContent}</div>,
  MinimizedRabbit: () => <div data-testid="minimized-rabbit" />,
  matrixAgentStore: {},
  overlayTalkAction: () => undefined,
  useMatrixAgentShortcut: vi.fn(),
}));
vi.mock("@matrix-os/ui/voice", () => ({ useActiveTalkController: () => null, useTalkNotice: () => undefined }));
vi.mock("../../../shell/src/components/matrix-agent/shell-matrix-agent-feed", () => ({ openTarget: vi.fn(), useShellMatrixAgentFeed: vi.fn() }));
vi.mock("../../../shell/src/components/matrix-agent/shell-matrix-agent-port", () => ({ createShellMatrixAgentPort: () => ({}), overlayTranscript: () => [] }));
vi.mock("../../../shell/src/components/matrix-agent/use-shell-matrix-agent-enabled", () => ({ useShellMatrixAgentEnabled: () => true }));

afterEach(cleanup);

it("keeps the Web Studio overlay available without a second floating rabbit", () => {
  const props = { chat: { messages: [], busy: false } as unknown as ChatState, openChat: vi.fn(), openModelSettings: vi.fn() };
  const { rerender } = render(<ShellMatrixAgentHost view="desktop" {...props} />);
  expect(screen.getByTestId("minimized-rabbit")).toBeInTheDocument();
  const overlay = screen.getByTestId("agent-overlay");

  rerender(<ShellMatrixAgentHost view="desktop" showMinimizedRabbit={false} {...props} />);
  expect(screen.queryByTestId("minimized-rabbit")).toBeNull();
  expect(screen.getByTestId("agent-overlay")).toBe(overlay);

  rerender(<ShellMatrixAgentHost view="studio" {...props} />);
  expect(screen.queryByTestId("minimized-rabbit")).toBeNull();
  expect(screen.getByTestId("agent-overlay")).toBe(overlay);

  rerender(<ShellMatrixAgentHost view="canvas" {...props} />);
  expect(screen.getByTestId("minimized-rabbit")).toBeInTheDocument();

  rerender(<ShellMatrixAgentHost view="studio" showMinimizedRabbit={false} onboardingContent={<button>Continue setup</button>} {...props} />);
  expect(screen.queryByTestId("minimized-rabbit")).toBeNull();
  expect(screen.getByTestId("agent-overlay")).toBe(overlay);
  expect(overlay).toContainElement(screen.getByRole("button", { name: "Continue setup" }));
});
