import { describe, expect, it } from "vitest";
import { installedAppAccountScope, installedAppPartition } from "@desktop/main/installed-apps/account-scope";

const alice = { signedIn: true, platformHost: "https://app.matrix-os.com", userId: "user_alice", runtimeSlot: "primary" };

describe("installed app account scope", () => {
  it("names one account on one Matrix computer and differs for any other account, computer or platform", () => {
    const scope = installedAppAccountScope(alice);
    expect(scope).toMatch(/^[0-9a-f]{64}$/);
    expect(installedAppAccountScope({ ...alice })).toBe(scope);
    expect(installedAppAccountScope({ ...alice, userId: "user_bob" })).not.toBe(scope);
    expect(installedAppAccountScope({ ...alice, runtimeSlot: "work" })).not.toBe(scope);
    expect(installedAppAccountScope({ ...alice, platformHost: "https://staging.matrix-os.com" })).not.toBe(scope);
  });

  it("has no scope while signed out", () => {
    expect(installedAppAccountScope({ ...alice, signedIn: false })).toBeNull();
    expect(installedAppAccountScope({ signedIn: true, platformHost: alice.platformHost, runtimeSlot: "primary" })).toBeNull();
  });

  it("gives two accounts with the same app slug separate persistent storage", () => {
    const aliceScope = installedAppAccountScope(alice)!;
    const bobScope = installedAppAccountScope({ ...alice, userId: "user_bob" })!;
    const alicePartition = installedAppPartition(aliceScope, "notes", "notes");
    expect(alicePartition).toMatch(/^persist:/);
    expect(alicePartition).not.toBe("persist:app-notes");
    expect(installedAppPartition(aliceScope, "notes", "notes")).toBe(alicePartition);
    expect(installedAppPartition(bobScope, "notes", "notes")).not.toBe(alicePartition);
    expect(installedAppPartition(aliceScope, "todo", "todo")).not.toBe(alicePartition);
  });

  it("gives a different app that takes over a slug its own persistent storage", () => {
    const scope = installedAppAccountScope(alice)!;
    expect(installedAppPartition(scope, "projects/notes", "notes")).not.toBe(installedAppPartition(scope, "notes", "notes"));
  });

  it("rejects a malformed scope or slug", () => {
    const scope = installedAppAccountScope(alice)!;
    expect(() => installedAppPartition("not-a-scope", "notes", "notes")).toThrow();
    expect(() => installedAppPartition(scope, "notes", "../notes")).toThrow();
  });
});
