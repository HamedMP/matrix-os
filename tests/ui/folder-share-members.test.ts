import { describe, expect, it, vi } from "vitest";
import { loadFolderShareMembers } from "../../packages/ui/src/collaboration/folder-share-members.js";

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
