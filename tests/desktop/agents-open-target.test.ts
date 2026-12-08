// @vitest-environment jsdom
// D63 (requests/ws4-to-ws3-agents-computer-scope.md): an Agents row opens its terminal on the row's computer.
// The handoff kept only workspace/tab ids, so a row from computer B opened B's ids on the current computer A.
// Another computer: switch the runtime first, verify the switch, then open; a failed switch leaves A alone.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openTerminalSession = vi.fn();
vi.mock("../../desktop/src/renderer/src/features/mission-control/navigation-roots", () => ({ openTerminalSession }));
const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: toastError } }));

const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { openAgentTerminal } = await import("../../desktop/src/renderer/src/features/agents/open-agent-terminal");

const target = { kind: "terminal", workspaceId: "tws_a", tabId: "t1" } as const;
let realSelect: ReturnType<typeof useConnection.getState>["selectRuntime"];

beforeEach(() => {
  openTerminalSession.mockClear();
  toastError.mockClear();
  realSelect = useConnection.getState().selectRuntime;
  useConnection.setState({ runtimeSlot: "primary", api: {} as never });
});
afterEach(() => { useConnection.setState({ selectRuntime: realSelect, runtimeSlot: null, api: null }); });

describe("openAgentTerminal", () => {
  it("opens on the current computer without switching", async () => {
    const selectRuntime = vi.fn();
    useConnection.setState({ selectRuntime });
    await openAgentTerminal(target, "primary");
    await openAgentTerminal(target, "this");
    expect(selectRuntime).not.toHaveBeenCalled();
    expect(openTerminalSession).toHaveBeenCalledTimes(2);
    expect(openTerminalSession).toHaveBeenCalledWith("tws_a:t1");
  });

  it("switches to the row's computer, verifies it, then opens there", async () => {
    const order: string[] = [];
    const selectRuntime = vi.fn(async (slot: string) => { order.push(`select:${slot}`); useConnection.setState({ runtimeSlot: slot, api: {} as never }); });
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

  it("refuses a malformed slot without switching", async () => {
    const selectRuntime = vi.fn();
    useConnection.setState({ selectRuntime });
    await openAgentTerminal(target, "computer:primary/../x");
    expect(selectRuntime).not.toHaveBeenCalled();
    expect(openTerminalSession).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});
