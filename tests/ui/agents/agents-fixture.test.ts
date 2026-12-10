import { describe, expect, it } from "vitest";
import { vi } from "vitest";
import { createAgentsFixtureStore } from "../../../packages/ui/src/agents/agents-fixture";

// Outcome: the Studio gallery's Agents frame (3c.1/3c.3) shows Figma's agents and every control
// changes them. Fault detected: a fixture response that fails the client's contract parse leaves
// the page on "Loading activity" forever.
describe("Agents gallery fixture", () => {
  it("loads Figma's agents on three computers and applies actions through the stream", async () => {
    const store = createAgentsFixtureStore();
    try {
      await vi.waitFor(() => expect(store.getSnapshot().every((computer) => computer.status === "ready")).toBe(true), { timeout: 3000 });
      const computers = store.getSnapshot();
      expect(computers.map((computer) => computer.name)).toEqual(["Main computer", "This computer", "build-server"]);
      expect(computers.reduce((total, computer) => total + Object.keys(computer.nodes).length, 0)).toBe(10);
      const main = computers[0]!;
      const review = Object.values(main.items).find((item) => item.title === "review-3753")!;
      await store.act("primary", review, { type: "dismiss", baseRevision: review.revision });
      await vi.waitFor(() => expect(Object.values(store.getSnapshot()[0]!.items).some((item) => item.title === "review-3753")).toBe(false));
      await store.markAllRead("gallery");
      await vi.waitFor(() => expect(Object.values(store.getSnapshot()[0]!.items).every((item) => item.readAt)).toBe(true));
      const fixCi = Object.values(store.getSnapshot()[0]!.nodes).find((node) => node.name === "fix-ci")!;
      await store.clientFor("primary")!.sessions.stop(fixCi.id);
      await vi.waitFor(() => expect(Object.values(store.getSnapshot()[0]!.nodes).find((node) => node.name === "fix-ci")!.state).toBe("finished"));
      // New agent and Send to several land in the fixture too.
      const client = store.clientFor("primary")!;
      const spawned = await client.spawn({ name: "gallery-run", harness: "codex", target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false, clientRequestId: "gallery-spawn-1" });
      await vi.waitFor(() => expect(Object.values(store.getSnapshot()[0]!.nodes).some((node) => node.id === spawned.node.id)).toBe(true));
      const broadcast = await client.broadcasts.send({ nodeIds: [spawned.node.id], text: "rebase on main", clientRequestId: "gallery-cast-1" });
      expect(broadcast.counts).toMatchObject({ total: 1, delivered: 1 });
      // Races (5.3b): the fixture race reads, picks a winner and saves as a benchmark.
      const [race] = await client.races.list();
      expect(race!.entries).toHaveLength(4);
      expect((await client.races.pick(race!.id, { entryId: race!.entries[0]!.id, baseRevision: race!.revision, confirmNoTests: false })).winnerEntryId).toBe(race!.entries[0]!.id);
      expect((await client.races.saveBenchmark(race!.id)).entries).toHaveLength(4);
    } finally {
      store.stop();
    }
  });
});

// Outcome: the gallery's 90.x board shows the watchdog's deadlock, refused wait and stall, and cancelling one
// wait clears the deadlock, as the gateway does.
describe("Agents gallery watchdog scenario", () => {
  it("reports a deadlock that one released wait resolves", async () => {
    const store = createAgentsFixtureStore(Date.now, "watchdog");
    try {
      await vi.waitFor(() => expect(store.getSnapshot()[0]!.status).toBe("ready"), { timeout: 3000 });
      const kinds = Object.values(store.getSnapshot()[0]!.items).map((item) => item.kind).sort();
      expect(kinds).toEqual(["agents.auth", "agents.maybe_input", "agents.out_of_usage", "deadlock", "info", "stalled"]);
      const client = store.clientFor("primary")!;
      const graph = await client.waitGraph.get("0f3c2a9d8e7b6a5c4d3e2f1a0b9c8d7e");
      expect(graph.edges).toHaveLength(2);
      expect((await client.inbox.stall(Object.values(store.getSnapshot()[0]!.items).find((item) => item.kind === "stalled")!.id)).screenState).toBe("unchanged");
      await client.waitGraph.release(graph.edges[0]!.id);
      await vi.waitFor(() => expect(Object.values(store.getSnapshot()[0]!.items).some((item) => item.kind === "deadlock")).toBe(false));
    } finally {
      store.stop();
    }
  });
});
