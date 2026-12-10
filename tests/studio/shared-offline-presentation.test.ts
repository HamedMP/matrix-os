// Spec 2789 §19 journey 100.6 (Figma `3653:2` Owner's computer is offline, ENG-767): what the hosts' offlinePresentation
// may say, from data the session already verified. Faults detected: an owner name, title or role from an unverified
// source (a roster page for another organization, an invitation for another owner); siblings from another owner, another
// runtime or another organization; data surviving a session change; a revoked item kept after the directory reloads;
// a computer name invented from anything (no authorized directory names a runtime); an empty answer instead of null.
import { describe, expect, it } from "vitest";
import { createStudioSharedPresentationCache, type StudioInboxInvitation } from "@matrix-os/ui/studio";

const ORG = "org_alpha1";
const SESSION = JSON.stringify(["user_me", "sess_1"]);
const LOCATOR = { scopeId: "10000000-0000-4000-8000-000000000001", runtimeId: "vps:0F9E8D7C-6B5A-4C3D-8E2F-1A0B9C8D7E6F", ownerId: "user_nima", kind: "terminal" as const, authorityGeneration: 2 };
const row = (n: number, extra: Record<string, unknown> = {}) => ({
  scopeId: `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`, runtimeId: "vps-0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f",
  ownerId: "user_nima", organizationId: ORG, kind: "folder" as const, authorityGeneration: 2, state: "available" as const, role: "editor" as const, ...extra,
});

describe("Studio shared offline presentation", () => {
  it("is null with nothing verified, and never names a computer", () => {
    const cache = createStudioSharedPresentationCache();
    expect(cache.present(SESSION, LOCATOR, ORG)).toBeNull();
    cache.recordDirectory(SESSION, ORG, [row(1, { title: "kiki" })], { first: true });
    expect(cache.present(SESSION, LOCATOR, ORG)).not.toHaveProperty("computerName");
  });

  it("names the owner only from the selected organization's roster, by actor id", () => {
    const cache = createStudioSharedPresentationCache();
    cache.bind(SESSION);
    cache.recordMembers(ORG, ORG, [{ actorId: "user_nima", displayName: "Nima" }, { actorId: "user_other", displayName: "Other" }]);
    cache.recordMembers("org_beta22", "org_beta22", [{ actorId: "user_nima", displayName: "Nima (Beta)" }]);
    // A page that answered for another organization than the one asked is not recorded.
    cache.recordMembers("org_gamma3", ORG, [{ actorId: "user_nima", displayName: "Spoofed" }]);
    expect(cache.present(SESSION, LOCATOR, ORG)?.ownerName).toBe("Nima");
    expect(cache.present(SESSION, LOCATOR, "org_beta22")?.ownerName).toBe("Nima (Beta)");
    expect(cache.present(SESSION, LOCATOR, "org_gamma3")).toBeNull();
    expect(cache.present(SESSION, { ...LOCATOR, ownerId: "user_nobody" }, ORG)).toBeNull();
  });

  it("falls back to a verified invitation preview's owner name for the same owner only", () => {
    const cache = createStudioSharedPresentationCache();
    cache.bind(SESSION);
    const invitation = (ownerId: string, ownerName?: string): StudioInboxInvitation => ({
      key: ownerId, locator: { ...LOCATOR, ownerId, scopeId: "10000000-0000-4000-8000-000000000099" },
      preview: ownerName ? { ownerName, role: "viewer" } : {}, decision: null,
    });
    expect(cache.present(SESSION, LOCATOR, ORG, [invitation("user_other", "Other"), invitation("user_nima")])).toBeNull();
    expect(cache.present(SESSION, LOCATOR, ORG, [invitation("user_nima", "Nima N")])?.ownerName).toBe("Nima N");
  });

  it("lists the same owner + logical runtime + organization's verified items, with generic titles when untitled", () => {
    const cache = createStudioSharedPresentationCache();
    cache.recordDirectory(SESSION, ORG, [
      row(1, { title: "kiki" }),
      row(2, { kind: "terminal", role: "viewer" }),
      row(3, { ownerId: "user_other", title: "not theirs" }),
      row(4, { runtimeId: "owned-elsewhere", title: "other computer" }),
      row(5, { organizationId: "org_beta22", title: "other org" }),
      { ...row(6), state: "offline" as const, role: undefined },
    ], { first: true });
    expect(cache.present(SESSION, LOCATOR, ORG)?.items).toEqual([
      { scopeId: row(1).scopeId, title: "kiki", kind: "folder", role: "editor" },
      { scopeId: row(2).scopeId, title: "Shared terminal", kind: "terminal", role: "viewer" },
    ]);
    expect(cache.present(SESSION, LOCATOR, "org_beta22")).toBeNull();
  });

  it("a reload of the first directory page drops items that are no longer listed; later pages add", () => {
    const cache = createStudioSharedPresentationCache();
    cache.recordDirectory(SESSION, ORG, [row(1, { title: "kiki" }), row(2, { title: "infra" })], { first: true });
    cache.recordDirectory(SESSION, ORG, [row(3, { title: "third" })], { first: false });
    expect(cache.present(SESSION, LOCATOR, ORG)?.items?.map((item) => item.title)).toEqual(["kiki", "infra", "third"]);
    cache.recordDirectory(SESSION, ORG, [row(2, { title: "infra" })], { first: true });
    expect(cache.present(SESSION, LOCATOR, ORG)?.items?.map((item) => item.title)).toEqual(["infra"]);
  });

  it("nothing survives a session change, and another session reads nothing", () => {
    const cache = createStudioSharedPresentationCache();
    cache.bind(SESSION);
    cache.recordMembers(ORG, ORG, [{ actorId: "user_nima", displayName: "Nima" }]);
    cache.recordDirectory(SESSION, ORG, [row(1, { title: "kiki" })], { first: true });
    const other = JSON.stringify(["user_b", "sess_2"]);
    expect(cache.present(other, LOCATOR, ORG)).toBeNull();
    cache.bind(other);
    expect(cache.present(other, LOCATOR, ORG)).toBeNull();
    expect(cache.present(SESSION, LOCATOR, ORG)).toBeNull();
    // A late page recorded for the old session is ignored.
    cache.recordDirectory(SESSION, ORG, [row(1, { title: "kiki" })], { first: true });
    expect(cache.present(other, LOCATOR, ORG)).toBeNull();
  });
});
