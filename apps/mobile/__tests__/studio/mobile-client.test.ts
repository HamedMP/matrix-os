import type { MatrixComputerList } from "@matrix-os/contracts";

import { createMobileMatrixClient, GatewayChangedError, type MobileClientDeps } from "../../lib/client";
import { jsonResponse } from "../mobile-shell-test-utils";

const inventory: MatrixComputerList = {
  items: [
    { handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] },
    { handle: "alice", runtimeSlot: "mac", label: "This computer", availability: "unavailable", kind: "owned", gatewayPath: "/vm/alice?runtime=mac", capabilities: [] },
  ],
  hasMore: false,
  limit: 20,
  selectedSlot: "primary",
};

function deps(over: Partial<MobileClientDeps> = {}): MobileClientDeps {
  return {
    getToken: async () => "clerk-token",
    getConnection: async () => ({ id: "hosted", url: "https://app.matrix-os.com", name: "Matrix OS Cloud", addedAt: 0 }),
    isHosted: () => true,
    hostedUrl: "https://app.matrix-os.com",
    listInventory: async () => inventory,
    listTerminals: async () => [],
    renameTerminal: async () => undefined,
    createTerminal: async () => "main:t1",
    terminalConnector: () => ({ connect: async () => null }),
    inboxList: async () => ({ items: [], nextCursor: null }),
    decideApproval: async () => ({ outcome: "applied" as const }),
    revokeApproval: async () => ({ outcome: "revoked" as const }),
    agentsJson: async () => { throw new Error("unused"); },
    now: () => 5_000,
    ...over,
  };
}

describe("mobile Matrix client adapter", () => {
  it("lists hosted computers in inventory order with absolute gateway URLs", async () => {
    const client = createMobileMatrixClient(deps());
    const computers = await client.computers.list();
    expect(computers.map((c) => [c.id, c.label, c.availability, c.baseUrl])).toEqual([
      // Matrix's fixed names read in sentence case on every surface (copy pass).
      ["alice:primary", "Main computer", "available", "https://app.matrix-os.com/vm/alice"],
      ["alice:mac", "This computer", "unavailable", "https://app.matrix-os.com/vm/alice?runtime=mac"],
    ]);
  });

  it("lists a self-hosted gateway as one computer and never calls the hosted inventory", async () => {
    const listInventory = jest.fn();
    const client = createMobileMatrixClient(deps({
      isHosted: () => false,
      getConnection: async () => ({ id: "self", url: "https://box.example.com", name: "Home server", addedAt: 0, token: "Basic abc" }),
      listInventory,
    }));
    const computers = await client.computers.list();
    expect(listInventory).not.toHaveBeenCalled();
    expect(computers).toEqual([expect.objectContaining({ id: "self:primary", label: "Home server", kind: "self_hosted", baseUrl: "https://box.example.com" })]);
  });

  it("summarizes a computer from its terminal tabs", async () => {
    const listTerminals = jest.fn(async () => [
      { id: "w:1", workspaceId: "w", tabId: "1", revision: 2, name: "fix-ci", cwd: "projects/matrix-os", status: "active" as const, visualStatus: "running" as const, agent: "claude" as const, projectId: "matrix-os" },
      { id: "w:2", workspaceId: "w", tabId: "2", revision: 1, name: "dev server", cwd: "projects", status: "active" as const, visualStatus: "idle" as const },
      { id: "w:3", workspaceId: "w", tabId: "3", revision: 1, name: "old", cwd: "projects", status: "exited" as const, visualStatus: "idle" as const },
    ]);
    const client = createMobileMatrixClient(deps({ listTerminals }));
    const [main] = await client.computers.list();
    const summary = await client.computer(main!.id).studio.computerSummary();
    expect(listTerminals).toHaveBeenCalledWith("https://app.matrix-os.com/vm/alice", expect.anything());
    expect(summary).toMatchObject({ computerId: "alice:primary", running: 1, needsYou: 0, asOf: 5_000 });
    expect(summary.sessions.map((s) => [s.id, s.status, s.agent, s.project])).toEqual([
      ["w:1", "working", "claude", "matrix-os"],
      ["w:2", "idle", undefined, undefined],
      ["w:3", "done", undefined, undefined],
    ]);
  });

  it("renames a terminal tab with its revision on the right computer", async () => {
    const renameTerminal = jest.fn(async () => undefined);
    const client = createMobileMatrixClient(deps({ renameTerminal }));
    await client.computers.list();
    await client.computer("alice:mac").sessions.rename({ id: "w:7", revision: 4 }, "new name");
    expect(renameTerminal).toHaveBeenCalledWith("https://app.matrix-os.com/vm/alice?runtime=mac", expect.any(Function), { workspaceId: "w", tabId: "7", revision: 4 }, "new name");
    await expect(client.computer("alice:mac").sessions.rename({ id: "bad", revision: 1 }, "x")).rejects.toThrow();
  });

  it("keeps queued rename requests on the gateway that owns the session", async () => {
    let url = "https://a.example";
    const renameTerminal = jest.fn(async (_baseUrl: string) => undefined);
    const client = createMobileMatrixClient(deps({
      isHosted: () => false,
      getConnection: async () => ({ id: "self", url, name: "Box", addedAt: 0, token: "Basic x" }),
      renameTerminal,
    }));
    await client.computers.list();
    const sessions = client.computer("self:primary").sessions;
    const terminal = { id: "w:t", revision: 1 };
    await sessions.rename(terminal, "one", { gateway: url });
    url = "https://b.example";
    await client.computers.list();

    await expect(sessions.rename(terminal, "two", { gateway: "https://a.example" })).rejects.toBeInstanceOf(GatewayChangedError);
    expect(renameTerminal).toHaveBeenCalledTimes(1);
    expect(renameTerminal.mock.calls[0]![0]).toBe("https://a.example");
  });

  it("lists a computer's rabbits through the WS-6 routes and posts revision-checked actions", async () => {
    const calls: { path: string; init: unknown }[] = [];
    const agentsJson = (async (_base: string, _token: unknown, path: string, init: unknown, parse: (value: unknown) => unknown) => {
      calls.push({ path, init });
      if (path === "/api/rabbits") {
        return parse({ nextCursor: null, rabbits: [{ rabbitId: "rb_1", handle: "pixel", name: "Pixel", career: "Designer", status: { state: "needs_you", asOf: "2026-12-08T02:00:00.000Z" }, home: { computerId: null, label: "Main computer" }, today: { kind: "unknown" }, revision: 2 }, { junk: true }] });
      }
      return parse({});
    }) as MobileClientDeps["agentsJson"];
    const client = createMobileMatrixClient(deps({ agentsJson }));
    await client.computers.list();
    const rows = await client.computer("alice:primary").rabbits.list();
    expect(rows.map((r) => [r.id, r.stateWord])).toEqual([["rb_1", "Needs you"]]);
    await client.computer("alice:primary").rabbits.pause("rb_1", 2);
    expect(calls.at(-1)).toEqual({ path: "/api/rabbits/rb_1/pause", init: { method: "POST", body: { baseRevision: 2 } } });
  });

  it("rejects a summary for a computer it does not know", async () => {
    const client = createMobileMatrixClient(deps());
    await expect(client.computer("nobody:primary").studio.computerSummary()).rejects.toThrow("Computer unavailable");
  });

  it("keeps at most 6 summary requests in flight across callers", async () => {
    const many: MatrixComputerList = {
      ...inventory,
      selectedSlot: null,
      items: Array.from({ length: 12 }, (_, index) => ({
        handle: "alice", runtimeSlot: index === 0 ? "primary" : `s${index}`, label: "Additional Computer" as const,
        availability: "available" as const, kind: "customer" as const,
        gatewayPath: index === 0 ? "/vm/alice" : `/vm/alice?runtime=s${index}`, capabilities: [],
      })),
    };
    let inFlight = 0;
    let peak = 0;
    const listTerminals = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return [];
    };
    const client = createMobileMatrixClient(deps({ listInventory: async () => many, listTerminals }));
    const computers = await client.computers.list();
    await Promise.all(computers.map((c) => client.computer(c.id).studio.computerSummary()));
    expect(peak).toBeLessThanOrEqual(6);
    expect(peak).toBeGreaterThan(1);
  });
});

describe("self-hosted credential (Greptile #4130)", () => {
  it("uses the live gateway connection, which holds the Basic Auth value storage never keeps", async () => {
    const { defaultMobileClientDeps } = require("../../lib/client");
    const live = { id: "custom", url: "https://box.example.com", name: "Self-hosted Matrix OS", addedAt: 0, token: "Basic abc" };
    const deps = defaultMobileClientDeps(async () => null, () => live);
    await expect(deps.getConnection()).resolves.toEqual(live);
  });
});

describe("computers known before the first list (Greptile #4131)", () => {
  it("revalidates cached computer inventory before opening its owner presence stream", async () => {
    const listInventory = jest.fn(async () => inventory);
    const client = createMobileMatrixClient(deps({ listInventory }));
    const originalSocket = global.WebSocket;
    const originalFetch = global.fetch;
    const close = jest.fn();
    let connected!: (url: string) => void;
    const opened = new Promise<string>((resolve) => { connected = resolve; });
    global.WebSocket = jest.fn((url: string) => { connected(url); return { close }; }) as unknown as typeof WebSocket;
    global.fetch = jest.fn(async () => jsonResponse({ token: "owner-events-token" }));
    const stop = client.computer("alice:primary").terminals.watchAgentPresence("https://app.matrix-os.com/vm/alice", jest.fn());
    try {
      expect(typeof stop).toBe("function");
      await expect(opened).resolves.toBe("wss://app.matrix-os.com/vm/alice/~runtime/primary/ws/terminal/events?token=owner-events-token");
      expect(listInventory).toHaveBeenCalledTimes(1);
      expect(global.fetch).toHaveBeenCalledWith("https://app.matrix-os.com/vm/alice/~runtime/primary/api/auth/ws-token", expect.anything());
    } finally {
      stop?.();
      global.WebSocket = originalSocket;
      global.fetch = originalFetch;
    }
    expect(close).toHaveBeenCalledWith(1000, "client stopped");
  });

  it("loads the inventory itself when a restored screen asks for a computer first", async () => {
    const listTerminals = jest.fn(async () => []);
    const client = createMobileMatrixClient(deps({ listTerminals }));
    await expect(client.computer("alice:primary").studio.computerSummary()).resolves.toMatchObject({ computerId: "alice:primary" });
    expect(listTerminals).toHaveBeenCalledTimes(1);
  });

  it("still rejects a computer the inventory does not have", async () => {
    const client = createMobileMatrixClient(deps());
    await expect(client.computer("bob:primary").studio.computerSummary()).rejects.toThrow("Computer unavailable.");
  });
});

describe("invalid session names (Greptile #4131)", () => {
  it("refuses a name the computer would reject, before any request", async () => {
    const { SessionRefusedError } = require("../../lib/client");
    const renameTerminal = jest.fn(async () => undefined);
    const client = createMobileMatrixClient(deps({ renameTerminal }));
    await client.computers.list();
    await expect(client.computer("alice:primary").sessions.rename({ id: "w:t", revision: 1 }, "sk-build")).rejects.toBeInstanceOf(SessionRefusedError);
    expect(renameTerminal).not.toHaveBeenCalled();
  });
});

describe("inbox paging (Greptile #4132)", () => {
  it("follows the cursor so later approvals appear, and reports a list cut at the cap", async () => {
    const page = (n: number) => Array.from({ length: 100 }, (_, i) => ({ id: `p${n}-${i}`, source: "agents", kind: "approval", state: "done", title: "t", actor: { name: "a" }, createdAt: 1, revision: 1 }));
    const inboxList = jest.fn(async (_base: string, _token: unknown, cursor: string | null) => {
      if (cursor === null) return { items: page(0), nextCursor: "c1" };
      return { items: [{ ...page(1)[0]!, id: "late-approval", state: "needs_you" }], nextCursor: null };
    });
    const client = createMobileMatrixClient(deps({ inboxList } as Partial<MobileClientDeps>));
    await client.computers.list();
    const result = await client.computer("alice:primary").agents.inbox.list();
    expect(inboxList).toHaveBeenCalledTimes(2);
    expect(inboxList.mock.calls[1]?.[2]).toBe("c1");
    expect(result.items.some((item) => item.id === "late-approval")).toBe(true);
    expect(result.nextCursor).toBeNull();
  });
});

describe("switching self-hosted gateways (Codex P1)", () => {
  it("opens terminals through the new gateway, never the old connector", async () => {
    let url = "https://a.example";
    const terminalConnector = jest.fn((_baseUrl: string) => ({ connect: async () => null }));
    const client = createMobileMatrixClient(deps({
      isHosted: () => false,
      getConnection: async () => ({ id: "self", url, name: "Box", addedAt: 0, token: "Basic x" }),
      terminalConnector,
    }));
    await client.computers.list();
    await client.computer("self:primary").terminals.connect({ sessionId: "w:t" } as never);
    url = "https://b.example";
    await client.computers.list();
    await client.computer("self:primary").terminals.connect({ sessionId: "w:t" } as never);
    expect(terminalConnector.mock.calls.map(([baseUrl]) => baseUrl)).toEqual(["https://a.example", "https://b.example"]);
  });
});

describe("inbox reads share the request limit without holding a slot (Codex P1)", () => {
  it("hands the limiter to each read instead of wrapping the whole inbox", async () => {
    let active = 0;
    let peak = 0;
    const inboxList = jest.fn(async (_base: string, _token: unknown, _cursor: string | null, run: <T>(task: () => Promise<T>) => Promise<T>) => {
      // Two nested reads per inbox (the list and a detail), each scheduled on its own.
      for (let i = 0; i < 2; i += 1) {
        await run(async () => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((resolve) => setTimeout(resolve, 2));
          active -= 1;
        });
      }
      return { items: [], nextCursor: null };
    });
    const many = { ...inventory, items: Array.from({ length: 10 }, (_, i) => ({ ...inventory.items[0]!, handle: `u${i}`, gatewayPath: `/vm/u${i}` })) };
    const client = createMobileMatrixClient(deps({ inboxList, listInventory: async () => many } as Partial<MobileClientDeps>));
    const computers = await client.computers.list();
    await Promise.all(computers.map((computer) => client.computer(computer.id).agents.inbox.list()));
    expect(inboxList).toHaveBeenCalledTimes(10);
    expect(peak).toBeLessThanOrEqual(6);
  });
});

describe("approval revoke through the client (D16)", () => {
  it("sends Undo to the computer that holds the approval", async () => {
    const revokeApproval = jest.fn(async () => ({ outcome: "revoked" as const }));
    const client = createMobileMatrixClient(deps({ revokeApproval } as Partial<MobileClientDeps>));
    await expect(client.computer("alice:primary").agents.approvals.revoke("apr_1", { decisionId: "dec_0001", revision: 5, device: "phone" })).resolves.toEqual({ outcome: "revoked" });
    expect(revokeApproval).toHaveBeenCalledWith("https://app.matrix-os.com/vm/alice", expect.any(Function), "apr_1", expect.objectContaining({ decisionId: "dec_0001", revision: 5 }));
  });
});
