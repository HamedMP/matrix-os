// Main computer terminals (herdr-parity c34d6e847c): presence comes from /ws/terminal/events TerminalTabFacts via
// tabAgentStatus, with the terminals an agent started (agentFacts.parentKey). Faults detected: Web panes stuck on
// "idle", children from another terminal, an unknown tab claiming a status.
import { describe, expect, it } from "vitest";
import { gatewayTerminalPresence } from "../../packages/ui/src/studio/model/terminal-presence";

const tab = (extra: Record<string, unknown>) => ({ state: "live", ...extra }) as never;

describe("gatewayTerminalPresence", () => {
  it("reads a live tab's legacy agent status, and is null for a tab the stream does not know", () => {
    const tabs = { "tws_a:tt_1": tab({ agentStatus: "working", statusMessage: "Running tests" }) };
    const presence = gatewayTerminalPresence("tws_a:tt_1", tabs, Date.now());
    expect(presence?.status).toBe("working");
    expect(gatewayTerminalPresence("tws_a:tt_9", tabs, Date.now())).toBeNull();
  });

  it("lists only the tabs whose agentFacts name it as parent", () => {
    const tabs = {
      "tws_a:tt_1": tab({ agentStatus: "working" }),
      "tws_a:tt_2": tab({ name: "tests", agentStatus: "working", agentFacts: { parentKey: "tws_a:tt_1" } }),
      "tws_a:tt_3": tab({ agentStatus: "idle", agentFacts: { parentKey: "tws_a:tt_9" } }),
    };
    expect(gatewayTerminalPresence("tws_a:tt_1", tabs, Date.now())?.children?.map((child) => [child.id, child.title])).toEqual([["tws_a:tt_2", "tests"]]);
  });
});
