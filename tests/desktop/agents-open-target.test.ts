// @vitest-environment jsdom
// D63 (requests/ws4-to-ws3-agents-computer-scope.md): an Agents row opens its terminal on the row's computer.
// The handoff kept only workspace/tab ids, so a row from computer B opened B's ids on the current computer A.
// Another computer: switch the runtime first, verify the switch, then open; a failed switch leaves A alone.
// Review (requests/ws3-carry-d63-navigation-review.md): the row belongs to the owner who clicked it; an account
// change during the switch, including a sign-out and back, opens nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openTerminalSession = vi.fn();
vi.mock("../../desktop/src/renderer/src/features/mission-control/navigation-roots", () => ({ openTerminalSession }));
const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: toastError } }));

const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { openAgentTerminal } = await import("../../desktop/src/renderer/src/features/agents/open-agent-terminal");

const WS = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;
const target = { kind: "terminal", workspaceId: WS, tabId: TAB } as const;
const OWNER = { status: "signed-in", userId: "owner", platformHost: "https://matrix.test", authGeneration: 7 } as const;
let initial: ReturnType<typeof useConnection.getState>;

beforeEach(() => {
  openTerminalSession.mockReset();
  toastError.mockClear();
  initial = useConnection.getState();
  useConnection.setState({ ...OWNER, runtimeSlot: "primary", api: {} as never });
});
afterEach(() => { useConnection.setState(initial, true); });

describe("openAgentTerminal", () => {
  it("opens on the current computer without switching", async () => {
    const selectRuntime = vi.fn();
    useConnection.setState({ selectRuntime });
    await openAgentTerminal(target, "primary");
    await openAgentTerminal(target, "this");
    expect(selectRuntime).not.toHaveBeenCalled();
    expect(openTerminalSession).toHaveBeenCalledTimes(2);
    expect(openTerminalSession).toHaveBeenCalledWith(`${WS}:${TAB}`);
  });

  it("switches to the row's computer, verifies it, then opens there", async () => {
    const order: string[] = [];
    const selectRuntime = vi.fn(async (slot: string) => { order.push(`select:${slot}`); useConnection.setState({ runtimeSlot: slot, authGeneration: 8, api: {} as never }); });
    openTerminalSession.mockImplementation(() => { order.push(`open:${useConnection.getState().runtimeSlot}`); });
    useConnection.setState({ selectRuntime });
    await openAgentTerminal(target, "preview-1");
    expect(order).toEqual(["select:preview-1", "open:preview-1"]);
  });

  it("a failed or unverified switch opens nothing and says so", async () => {
    useConnection.setState({ selectRuntime: vi.fn(async () => { throw new Error("denied"); }) });
    await openAgentTerminal(target, "preview-1");
    useConnection.setState({ selectRuntime: vi.fn(async () => undefined) });
    await openAgentTerminal(target, "preview-1");
    expect(openTerminalSession).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(2);
    expect(useConnection.getState().runtimeSlot).toBe("primary");
  });

  it("opens nothing when another owner is signed in after the switch", async () => {
    useConnection.setState({ selectRuntime: vi.fn(async (slot: string) => { useConnection.setState({ runtimeSlot: slot, userId: "another-owner", authGeneration: 9, api: {} as never }); }) });
    await openAgentTerminal(target, "build-server");
    expect(openTerminalSession).not.toHaveBeenCalled();
  });

  it("opens nothing after a sign-out and back during the switch, even as the same user", async () => {
    useConnection.setState({ selectRuntime: vi.fn(async (slot: string) => {
      useConnection.setState({ status: "signed-out", userId: null, api: null });
      useConnection.setState({ ...OWNER, runtimeSlot: slot, authGeneration: 10, api: {} as never });
    }) });
    await openAgentTerminal(target, "build-server");
    expect(openTerminalSession).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("refuses a malformed slot or terminal ref without switching", async () => {
    const selectRuntime = vi.fn();
    useConnection.setState({ selectRuntime });
    await openAgentTerminal(target, "computer:primary/../x");
    await openAgentTerminal({ kind: "terminal", workspaceId: "main", tabId: "t1" }, "build-server");
    expect(selectRuntime).not.toHaveBeenCalled();
    expect(openTerminalSession).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(2);
  });
});
