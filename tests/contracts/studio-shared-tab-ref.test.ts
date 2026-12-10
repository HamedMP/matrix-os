// ENG-767 (WS-5 / fid-shell / WS-11 converged): a shared resource opens as one first-class tab ref carrying the
// directory locator restore needs: { kind: 'shared', resourceKind, scopeId, runtimeId, ownerId, authorityGeneration,
// terminalIncarnation? }, keyed by its scope alone so a restore with a newer generation reuses the same tab. It has
// no computerId: the resource lives on another owner's runtime and is reached by scope.
// Faults: a malformed or over-long locator accepted, a computerId smuggled in, a generation bump opening a second tab.
import { describe, expect, it } from "vitest";
import { StudioTabRefSchema, studioTabKey } from "@matrix-os/contracts/studio";

const SCOPE = "0b6f7c8d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";
const shared = { kind: "shared", resourceKind: "chat", scopeId: SCOPE, runtimeId: "owned-9a7e0001", ownerId: "user_2abc", authorityGeneration: 3 } as const;

describe("shared tab ref", () => {
  it("parses the locator for every shared resource kind, with an optional terminal incarnation", () => {
    for (const resourceKind of ["chat", "terminal", "project", "folder", "file"] as const) {
      expect(StudioTabRefSchema.safeParse({ ...shared, resourceKind }).success).toBe(true);
    }
    expect(StudioTabRefSchema.safeParse({ ...shared, resourceKind: "terminal", terminalIncarnation: "inc-7" }).success).toBe(true);
  });

  it("refuses a bad scope, kind, id, generation, or any extra key such as computerId", () => {
    const bad = [
      { ...shared, scopeId: "not-a-uuid" },
      { ...shared, resourceKind: "app" },
      { ...shared, ownerId: "" },
      { ...shared, runtimeId: "x".repeat(129) },
      { ...shared, ownerId: "user 2abc" },
      { ...shared, authorityGeneration: -1 },
      { ...shared, authorityGeneration: 1.5 },
      { ...shared, terminalIncarnation: "../x" },
      { ...shared, computerId: "computer:primary" },
    ];
    for (const ref of bad) expect(StudioTabRefSchema.safeParse(ref).success).toBe(false);
    const { authorityGeneration: _dropped, ...missing } = shared;
    expect(StudioTabRefSchema.safeParse(missing).success).toBe(false);
  });

  it("keys the tab by scope alone, so a newer generation restores into the same tab", () => {
    const ref = StudioTabRefSchema.parse(shared);
    expect(studioTabKey(ref)).toBe(`shared|${SCOPE}`);
    expect(studioTabKey(StudioTabRefSchema.parse({ ...shared, authorityGeneration: 4, runtimeId: "owned-other" }))).toBe(`shared|${SCOPE}`);
  });
});
