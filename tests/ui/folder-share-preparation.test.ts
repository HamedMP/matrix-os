import { describe, expect, it, vi } from "vitest";
import { loadFolderShareMembers, readFolderShareVersion } from "../../packages/ui/src/collaboration/folder-share-preparation.js";

function member(id: string, name = id) {
  return { actorId: `user_${id}`, displayName: name, role: "org:member", joinedAt: "2026-12-01T00:00:00.000Z" };
}

// ENG-767 100.1 picker members (WS-11: caller-scoped, owner filtered by the host). Faults: the owner offered as a
// recipient, an unverified or malformed member list used, pages beyond the cap fetched, or the owner unknown and the
// list shown anyway.
describe("loadFolderShareMembers", () => {
  it("pages through the organization's members, drops the owner and duplicates, and keeps only the picker fields", async () => {
    const get = vi.fn(async (path: string) => path.endsWith("/members")
      ? { members: [member("owner", "Me"), member("ana", "Ana")], nextCursor: "c2" }
      : { members: [member("ana", "Ana"), member("bo", "Bo")] });
    const members = await loadFolderShareMembers({ api: { get }, organizationId: "org_team", ownerActorId: "user_owner" });
    expect(members).toEqual([{ actorId: "user_ana", displayName: "Ana" }, { actorId: "user_bo", displayName: "Bo" }]);
    expect(get).toHaveBeenNthCalledWith(1, "/api/organizations/org_team/members");
    expect(get).toHaveBeenNthCalledWith(2, "/api/organizations/org_team/members?cursor=c2");
  });

  it("stops at 500 members", async () => {
    let page = 0;
    const get = vi.fn(async () => {
      page += 1;
      return { members: Array.from({ length: 100 }, (_, index) => member(`p${page}_${index}`)), nextCursor: `c${page}` };
    });
    const members = await loadFolderShareMembers({ api: { get }, organizationId: "org_team", ownerActorId: "user_owner" });
    expect(members).toHaveLength(500);
    expect(get).toHaveBeenCalledTimes(5);
  });

  it("refuses a malformed page and an unknown owner", async () => {
    await expect(loadFolderShareMembers({ api: { get: async () => ({ members: [{ actorId: "x" }] }) }, organizationId: "org_team", ownerActorId: "user_owner" })).rejects.toThrow();
    const get = vi.fn();
    await expect(loadFolderShareMembers({ api: { get }, organizationId: "org_team", ownerActorId: null })).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });
});

// WS-11: the picker's resource version is the registered project's successful preflight resourceRevision (a read; no
// scope is prepared before confirmation). Faults: preflight for another project or runtime, a revision used from an
// ineligible or malformed answer, or a project already shared with another organization not said so.
describe("readFolderShareVersion", () => {
  const PATH = "/api/collaboration/runtimes/rt_1/scopes/preflight";
  it("reads the project's preflight revision", async () => {
    const post = vi.fn(async () => ({ eligible: true, resourceRevision: "1765400000000", confirmationToken: "t".repeat(64) }));
    expect(await readFolderShareVersion({ api: { post }, runtimeId: "rt_1", projectId: "proj_web", organizationId: "org_team" })).toEqual({ ok: true, version: "1765400000000" });
    expect(post).toHaveBeenCalledWith(PATH, { kind: "project", resourceId: "proj_web", organizationId: "org_team" });
  });

  it("names an organization mismatch and treats anything else as unavailable", async () => {
    const call = (answer: unknown) => readFolderShareVersion({ api: { post: async () => answer }, runtimeId: "rt_1", projectId: "proj_web", organizationId: "org_team" });
    expect(await call({ eligible: false, reason: "organization_mismatch", resourceRevision: "1" })).toEqual({ ok: false, reason: "organization_mismatch" });
    expect(await call({ eligible: false, reason: "unsupported", resourceRevision: "1" })).toEqual({ ok: false, reason: "unavailable" });
    expect(await call({ nope: true })).toEqual({ ok: false, reason: "unavailable" });
  });
});
