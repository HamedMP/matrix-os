import { describe, expect, it } from "vitest";
import { fixtureRows } from "./fixtures";

const row = (chat: string | null, id: string) => fixtureRows(chat).find((candidate) => candidate.id === id);

describe("Figma fixture rows follow the chat frame", () => {
  it("draws the 3b.13 rows without a chat frame", () => {
    expect(row(null, "flaky")).toMatchObject({ status: "done", meta: "Done" });
    expect(row(null, "landing")).toMatchObject({ status: "idle", meta: "1h" });
  });

  it("marks Flaky working in 3b.3 and 5.1, needing you in 3b.4", () => {
    expect(row("streaming", "flaky")).toMatchObject({ status: "working", meta: "2m" });
    expect(row("master", "flaky")).toMatchObject({ status: "working", meta: "2m" });
    expect(row("approval", "flaky")).toMatchObject({ status: "needs-you", meta: "Needs you", metaTone: "needs-you" });
  });

  it("marks Landing copy failed in 3b.5 and ignores unknown frames", () => {
    expect(row("error", "landing")).toMatchObject({ status: "failed", meta: "exit 1", metaTone: "failed" });
    expect(row("bogus", "flaky")).toMatchObject({ status: "done" });
  });
});
