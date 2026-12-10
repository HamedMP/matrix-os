// @vitest-environment jsdom
// Review regressions against the existing WS-3 D63 producer, not a second implementation.
import { beforeEach, expect, it, vi } from "vitest";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { openAgentTerminal } from "@desktop/renderer/src/features/agents/open-agent-terminal";
import { openWebAgentTerminal } from "@/lib/agent-terminal-open";

const opened = vi.hoisted(() => ({ desktop: vi.fn(), web: vi.fn() }));
vi.mock("@desktop/renderer/src/features/mission-control/navigation-roots", () => ({ openTerminalSession: opened.desktop }));
vi.mock("@/lib/terminal-session-open", () => ({ openTerminalSession: opened.web }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
const target = { kind: "terminal" as const, workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/vm/owner");
  useConnection.setState({ ...useConnection.getInitialState(), status: "signed-in", userId: "owner", platformHost: "https://matrix.test", runtimeSlot: "primary", authGeneration: 7, api: {} as never }, true);
});

it("does not open a stale owner's row after the switch refresh publishes another signed-in owner", async () => {
  useConnection.setState({ selectRuntime: vi.fn(async slot => {
    useConnection.setState({ runtimeSlot: slot, userId: "another-owner", authGeneration: 9, api: {} as never });
  }) });
  await openAgentTerminal(target, "build-server");
  expect(opened.desktop).not.toHaveBeenCalled();
});

it("does not navigate B's colliding terminal IDs to a valid gateway path belonging to A", async () => {
  const navigate = vi.fn();
  await openWebAgentTerminal(target, "build-server", {
    currentSlot: "primary", navigate,
    computers: { get: async () => ({ gatewayPath: "/vm/owner", runtimeSlot: "primary" }) },
  });
  expect(navigate).not.toHaveBeenCalled();
  expect(opened.web).not.toHaveBeenCalled();
});

it("does not replace the person's later Web navigation with a delayed row lookup", async () => {
  let resolve!: (value: { gatewayPath: string }) => void;
  const navigate = vi.fn();
  const pending = openWebAgentTerminal(target, "build-server", {
    currentSlot: "primary", navigate, computers: { get: () => new Promise(done => { resolve = done; }) },
  });
  window.history.replaceState(null, "", "/vm/other?runtime=other-server");
  resolve({ gatewayPath: "/vm/owner?runtime=build-server" });
  await pending;
  expect(navigate).not.toHaveBeenCalled();
});

it("hands a remote chat to its own Web slot and consumes it there exactly once", async () => {
  const { openWebAgentChat, consumeAgentChatHandoff } = await import("@/lib/agent-terminal-open");
  const navigate = vi.fn();
  const open = vi.fn();
  const record = { runtimeSlot: "build", handle: "owner", gatewayPath: "/vm/owner?runtime=build" };
  await openWebAgentChat("chat_shared", "build", { currentSlot: "primary", navigate, computers: { get: async () => record } }, open);
  expect(open).not.toHaveBeenCalled();
  const path = navigate.mock.calls[0]![0];
  window.history.replaceState(null, "", path);
  consumeAgentChatHandoff(open);
  consumeAgentChatHandoff(open);
  expect(open.mock.calls).toEqual([["chat_shared"]]);
  window.history.replaceState(null, "", path.replace("runtime=build", "runtime=primary"));
  consumeAgentChatHandoff(open);
  expect(open).toHaveBeenCalledTimes(1);
});

it("opens a chat on Electron only after switching to its verified computer", async () => {
  const { openAgentChat } = await import("@desktop/renderer/src/features/agents/open-agent-terminal");
  const open = vi.fn();
  useConnection.setState({ selectRuntime: vi.fn(async slot => { useConnection.setState({ runtimeSlot: slot, api: {} as never }); }) });
  await openAgentChat("chat_shared", "build", open);
  expect(open.mock.calls).toEqual([["chat_shared"]]);
  useConnection.setState({ selectRuntime: vi.fn(async slot => { useConnection.setState({ runtimeSlot: slot, userId: "different" }); }) });
  await openAgentChat("chat_shared", "primary", open);
  expect(open).toHaveBeenCalledTimes(1);
});
