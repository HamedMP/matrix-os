import { describe, expect, it } from "vitest";
import { DiscoveryEventSchema } from "../../../packages/contracts/src/discovery/events.js";

const base = { seq: 1, programmeId: "dpg_abcdefghijklmnopqrstuvwxyz", type: "programme.updated", at: "2026-12-08T00:00:00.000Z" };

describe("discovery events carry ids and states only", () => {
  it("accepts ids, states, counts and revisions", () => {
    expect(DiscoveryEventSchema.safeParse({ ...base, payload: { revision: 3, status: "active", interviewId: "div_abcdefghijklmnopqrstuvwxyz" } }).success).toBe(true);
  });

  it("rejects free text such as names, emails or quotes", () => {
    for (const value of ["Jonas Berg", "jonas@acme.test", "We re-key every invoice by hand"]) {
      expect(DiscoveryEventSchema.safeParse({ ...base, payload: { who: value } }).success).toBe(false);
    }
  });
});
