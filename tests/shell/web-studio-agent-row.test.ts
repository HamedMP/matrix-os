// WS-4/D63 on Web: an agent row on another computer (listed or not) opens on that computer through the Agents opener;
// this computer's rows are left to the by-ref open. Faults detected: another computer's terminal ids opened on this
// document; an unlisted agent row doing nothing; an inert row or a plain terminal row routed to another computer.
import { afterEach, describe, expect, it, vi } from "vitest";

const openWebAgentRow = vi.hoisted(() => vi.fn());
vi.mock("@/components/agents/open-web-agent-row", () => ({ openWebAgentRow }));

import type { SidebarRow } from "@matrix-os/ui/studio";
import { openWebStudioAgentRow } from "../../shell/src/components/studio/web-studio-agent-row";

const row = (computerId: string, extra: Partial<Extract<SidebarRow, { type: "session" }>> = {}): SidebarRow => ({
  type: "session", key: `a:${computerId}:n1`, depth: 0, computerId, projectId: "__loose__",
  session: { id: "tws_x:tt_y", title: "worker", kind: "agent", status: "needs-you" }, node: { nodeId: "n1", role: "agent", name: "worker", runtimeSlot: "qa" },
  ...extra,
});

afterEach(() => { openWebAgentRow.mockClear(); });

describe("openWebStudioAgentRow", () => {
  it("opens another computer's agent terminal on its runtime slot", () => {
    expect(openWebStudioAgentRow(row("computer:qa"), "computer:primary")).toBe(true);
    expect(openWebAgentRow).toHaveBeenCalledWith({ workspaceId: "tws_x", tabId: "tt_y" }, "qa");
  });

  it("leaves this computer's rows, inert rows and plain terminals to the usual open", () => {
    expect(openWebStudioAgentRow(row("computer:primary"), "computer:primary")).toBe(false);
    expect(openWebStudioAgentRow(row("computer:qa", { inert: true }), "computer:primary")).toBe(false);
    expect(openWebStudioAgentRow(row("computer:qa", { node: undefined }), "computer:primary")).toBe(false);
    expect(openWebAgentRow).not.toHaveBeenCalled();
  });
});
