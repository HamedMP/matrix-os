import { ComputerSummarySchema, StudioComputerListSchema } from "../../lib/studio/schemas";
import { studioOwnerOf, studioQueryKeys } from "../../lib/studio/cache-keys";
import { createMobileMatrixClient } from "../../lib/client";

describe("Studio launch cache (MB-S5)", () => {
  it("claims only Studio keys and only for a signed-in owner", () => {
    expect(studioOwnerOf(studioQueryKeys.computers("user_1"), "studio-computers")).toBe("user_1");
    expect(studioOwnerOf(studioQueryKeys.summary("user_1", "a:primary"), "studio-sessions")).toBe("user_1");
    expect(studioOwnerOf(studioQueryKeys.summary("user_1", "a:primary"), "studio-computers")).toBeNull();
    expect(studioOwnerOf(["chats", "user_1"], "studio-computers")).toBeNull();
    expect(studioOwnerOf(studioQueryKeys.computers("self-hosted"), "studio-computers")).toBeNull();
  });

  it("round-trips the real client's output through the disk schemas", async () => {
    const client = createMobileMatrixClient({
      getToken: async () => "t",
      getConnection: async () => ({ id: "h", url: "https://app.matrix-os.com", name: "Cloud", addedAt: 0 }),
      isHosted: () => true,
      hostedUrl: "https://app.matrix-os.com",
      listInventory: async () => ({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" }),
      listTerminals: async () => [{ id: "w:1", workspaceId: "w", tabId: "1", revision: 2, name: "fix-ci", cwd: "p", status: "active", visualStatus: "running", agent: "claude" }],
      renameTerminal: async () => undefined,
      createTerminal: async () => "w:2",
      terminalConnector: () => ({ connect: async () => null }),
    inboxList: async () => ({ items: [], nextCursor: null }),
    decideApproval: async () => ({ outcome: "applied" as const }),
    revokeApproval: async () => ({ outcome: "revoked" as const }),
    agentsJson: async () => { throw new Error("unused"); },
      now: () => 1_000,
    });
    const computers = await client.computers.list();
    expect(StudioComputerListSchema.parse(JSON.parse(JSON.stringify(computers)))).toEqual(computers);
    const summary = await client.computer(computers[0]!.id).studio.computerSummary();
    expect(ComputerSummarySchema.parse(JSON.parse(JSON.stringify(summary)))).toEqual(summary);
  });
});
