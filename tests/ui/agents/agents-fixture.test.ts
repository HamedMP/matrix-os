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
      expect(computers.map((computer) => computer.name)).toEqual(["Main computer", "This Mac", "build-server"]);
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
    } finally {
      store.stop();
    }
  });
});
