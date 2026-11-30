/**
 * Employee identity and person links in the factory store (spec 2730
 * "Employees", "Who can do what"): owner edits guarded by the employee's
 * revision, avatar metadata, and the manual GitHub and Linear links that
 * membership resolution reads.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FactoryError } from "@matrix-os/contracts/factory";
import { toFactoryEmployee } from "../../../../packages/gateway/src/factory/store/mappers.js";
import { createFactoryStoreFixture, employeeInput, type FactoryStoreFixture } from "./helpers.js";

const code = (promise: Promise<unknown>) => promise.then(
  () => "resolved",
  (error: unknown) => (error instanceof FactoryError ? error.code : `unexpected:${String(error)}`),
);

let fx: FactoryStoreFixture;
beforeEach(async () => {
  fx = await createFactoryStoreFixture();
  await fx.store.createEmployee({ ...employeeInput("emp_ada000001", "ada"), name: "Ada" });
});
afterEach(async () => { await fx.destroy(); });

describe("employee identity", () => {
  it("starts with a generated avatar, no title and the default signature style", async () => {
    const row = (await fx.store.getEmployee("emp_ada000001"))!;
    expect(toFactoryEmployee(row, [])).toMatchObject({ title: null, bio: null, signatureStyle: "name_role", avatar: { kind: "generated" } });
  });

  // Fault detected: two owner tabs overwrote each other's identity edits.
  it("updates identity only at the base revision and clears empty fields", async () => {
    const row = (await fx.store.getEmployee("emp_ada000001"))!;
    const updated = await fx.store.updateEmployeeIdentity("emp_ada000001", Number(row.revision), {
      name: "Ada L", title: "Staff engineer", bio: "Builds settings.", signatureStyle: "name_title",
    });
    expect(updated).toMatchObject({ name: "Ada L", title: "Staff engineer", bio: "Builds settings.", signature_style: "name_title" });
    expect(Number(updated.revision)).toBe(Number(row.revision) + 1);
    expect(await code(fx.store.updateEmployeeIdentity("emp_ada000001", Number(row.revision), { title: "Late" }))).toBe("revision_conflict");
    const cleared = await fx.store.updateEmployeeIdentity("emp_ada000001", Number(updated.revision), { title: "", bio: null });
    expect(cleared).toMatchObject({ name: "Ada L", title: null, bio: null });
    expect(await code(fx.store.updateEmployeeIdentity("emp_missing01", 1, { title: "x" }))).toBe("not_found");
  });

  // Fault detected: a public URL synced for an older image was attached to a newer upload.
  it("keeps the avatar's public URL tied to the image it was synced for", async () => {
    const withAvatar = await fx.store.setEmployeeAvatar("emp_ada000001", { type: "png", etag: "a".repeat(32) });
    expect(toFactoryEmployee(withAvatar, []).avatar).toEqual({ kind: "uploaded", etag: "a".repeat(32), slackReady: false });
    await fx.store.setEmployeeAvatar("emp_ada000001", { type: "webp", etag: "b".repeat(32) });
    expect(await fx.store.setEmployeeAvatarPublicUrl("emp_ada000001", "a".repeat(32), "https://app.example/factory/avatars/x")).toBeUndefined();
    const synced = (await fx.store.setEmployeeAvatarPublicUrl("emp_ada000001", "b".repeat(32), "https://app.example/factory/avatars/y"))!;
    expect(toFactoryEmployee(synced, []).avatar).toEqual({ kind: "uploaded", etag: "b".repeat(32), slackReady: true });
    const removed = await fx.store.setEmployeeAvatar("emp_ada000001", null);
    expect(removed).toMatchObject({ avatar_type: null, avatar_etag: null, avatar_public_url: null });
  });
});

describe("person links", () => {
  // Fault detected: two Matrix people claimed the same GitHub login, so PR comments were attributed to either.
  it("keeps a GitHub login and a Linear user linked to one person each", async () => {
    await fx.store.setGithubLink("user_member", { login: "Nima-N", permission: "write", writer: true, by: "user:user_member" });
    expect(await code(fx.store.setGithubLink("user_other", { login: "nima-n", permission: "write", writer: true, by: "user:user_owner" }))).toBe("link_taken");
    expect((await fx.store.findPersonByGithubLogin("NIMA-n"))?.user_id).toBe("user_member");
    await fx.store.setLinearLink("user_member", { organizationId: "org_lin", linearUserId: "lin_user_1", displayName: "Nima", by: "user:user_owner" });
    expect(await code(fx.store.setLinearLink("user_other", { organizationId: "org_lin", linearUserId: "lin_user_1", displayName: "Nima", by: "user:user_owner" }))).toBe("link_taken");
    expect((await fx.store.findPersonByLinearUser("org_lin", "lin_user_1"))?.user_id).toBe("user_member");
    expect(await fx.store.findPersonByLinearUser("org_other", "lin_user_1")).toBeUndefined();
    const links = await fx.store.listPersonLinks(["user_member", "user_other"]);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ github_login: "Nima-N", github_writer: true, linear_display_name: "Nima" });
  });

  it("removes one link without touching the other", async () => {
    await fx.store.setGithubLink("user_member", { login: "nima", permission: "read", writer: false, by: "user:user_member" });
    await fx.store.setLinearLink("user_member", { organizationId: "org_lin", linearUserId: "lin_user_1", displayName: "Nima", by: "user:user_owner" });
    await fx.store.setGithubLink("user_member", null);
    expect(await fx.store.getPersonLink("user_member")).toMatchObject({ github_login: null, linear_user_id: "lin_user_1" });
    await fx.store.setLinearLink("user_member", null);
    expect(await fx.store.getPersonLink("user_member")).toBeUndefined();
  });
});
