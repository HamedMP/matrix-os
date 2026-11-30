/**
 * Employee identity and linked-account routes (spec 2730 "Employees", "Who
 * can do what"), over the real coordinator routes, store and avatar files with
 * a recording platform double.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EmployeeResponseSchema, FACTORY_API_BASE, FACTORY_AVATAR_MAX_BYTES, LinkedAccountsResponseSchema, LinkedPersonResponseSchema,
  type PlatformLinkedAccountsResponse,
} from "@matrix-os/contracts/factory";
import { createFactoryAvatarFiles, FACTORY_AVATAR_DIR } from "../../../../packages/gateway/src/factory/identity/avatar-files.js";
import { createLinkedAccountsService } from "../../../../packages/gateway/src/factory/identity/linked-accounts.js";
import type { FactoryIdentityPlatform, GithubPermission } from "../../../../packages/gateway/src/factory/identity/platform-client.js";
import { createEmployeeIdentityService } from "../../../../packages/gateway/src/factory/identity/service.js";
import type { FactoryCoordinator } from "../../../../packages/gateway/src/factory/coordinator/index.js";
import { OWNER_ID, PROJECT_ID, createCoordinatorFixture, type CoordinatorFixture } from "./helpers.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 9, 9]);

interface FakePlatform extends FactoryIdentityPlatform {
  avatars: Map<string, number>;
  people: PlatformLinkedAccountsResponse | null;
  permissions: Map<string, GithubPermission | null>;
  putFails: boolean;
}

function fakePlatform(): FakePlatform {
  const platform: FakePlatform = {
    avatars: new Map(),
    people: {
      people: [
        { actorId: OWNER_ID, displayName: "Hamed", slack: { linked: true }, linear: { status: "matched", displayName: "Hamed M" } },
        { actorId: "user_member", displayName: "Nima", slack: { linked: false }, linear: { status: "not_matched", displayName: null } },
        { actorId: "user_stranger", displayName: "Stranger", slack: { linked: true }, linear: { status: "matched", displayName: "S" } },
      ],
    },
    permissions: new Map([["nima-gh", "write"], ["reader", "read"]]),
    putFails: false,
    async putAvatar(employeeId) {
      if (platform.putFails) return { ok: false };
      platform.avatars.set(employeeId, (platform.avatars.get(employeeId) ?? 0) + 1);
      return { ok: true, url: `https://app.example.com/factory/avatars/${"t".repeat(42)}${platform.avatars.get(employeeId)}` };
    },
    async deleteAvatar(employeeId) {
      platform.avatars.delete(employeeId);
      return true;
    },
    async linkedAccounts() { return platform.people; },
    async linearUserLookup(email) {
      return email === "nima@other.example"
        ? { ok: true, organizationId: "org_lin", linearUserId: "lin_nima", displayName: "Nima N" }
        : { ok: false, code: "link_not_found" };
    },
    async githubPermission(_repo, login) {
      return platform.permissions.has(login.toLowerCase()) ? { ok: true, permission: platform.permissions.get(login.toLowerCase()) ?? null } : { ok: true, permission: "none" };
    },
  };
  return platform;
}

let fx: CoordinatorFixture;
let coordinator: FactoryCoordinator;
let home: string;
let platform: FakePlatform;

beforeEach(async () => {
  fx = await createCoordinatorFixture();
  await fx.hire("emp_ada000001", "ada", ["engineer"]);
  home = await mkdtemp(join(tmpdir(), "factory-identity-"));
  platform = fakePlatform();
  const identity = createEmployeeIdentityService({ store: fx.store, avatars: createFactoryAvatarFiles({ homePath: home }), platform, log: () => undefined });
  const linkedAccounts = createLinkedAccountsService({
    ownerId: OWNER_ID, store: fx.store, registry: fx.registry, platform,
    resolveProject: async (slug) => (slug === "matrix-os" ? PROJECT_ID : null),
    projectIds: async (userId) => (userId === OWNER_ID ? "all" : userId === "user_member" ? [PROJECT_ID] : []),
    log: () => undefined,
  });
  coordinator = fx.restart({ identity, linkedAccounts });
});
afterEach(async () => {
  await coordinator.stop();
  await fx.destroy();
  await rm(home, { recursive: true, force: true });
});

function call(path: string, init: { method?: string; user?: string; body?: unknown; raw?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "x-test-user": init.user ?? "user_owner", ...(init.headers ?? {}) };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return coordinator.routes().request(`${FACTORY_API_BASE}${path}`, {
    method: init.method ?? "GET", headers,
    ...(init.raw !== undefined ? { body: init.raw } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

async function revision(): Promise<number> {
  return Number((await fx.store.getEmployee("emp_ada000001"))!.revision);
}

describe("employee identity routes", () => {
  // Fault detected: a project member could rename an employee or change its avatar.
  it("lets the owner edit identity and keeps members read-only", async () => {
    const body = { baseRevision: await revision(), title: "Staff engineer", bio: "Builds settings.", signatureStyle: "name_title" };
    const member = await call("/employees/emp_ada000001/identity", { method: "PATCH", user: "user_member", body });
    expect(member.status).toBe(403);
    expect((await call("/employees/emp_ada000001/avatar", { method: "PUT", user: "user_member", raw: PNG })).status).toBe(403);
    const owner = await call("/employees/emp_ada000001/identity", { method: "PATCH", body });
    expect(owner.status).toBe(200);
    const { employee } = EmployeeResponseSchema.parse(await owner.json());
    expect(employee).toMatchObject({ title: "Staff engineer", bio: "Builds settings.", signatureStyle: "name_title" });
    const stale = await call("/employees/emp_ada000001/identity", { method: "PATCH", body: { ...body, title: "Late" } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: { code: "revision_conflict" } });
    const listed = await (await call("/employees", { user: "user_member" })).json() as { employees: Array<{ title: string | null }> };
    expect(listed.employees[0]!.title).toBe("Staff engineer");
  });

  it("refuses an empty identity patch and an over-long bio", async () => {
    expect((await call("/employees/emp_ada000001/identity", { method: "PATCH", body: { baseRevision: await revision() } })).status).toBe(400);
    const long = await call("/employees/emp_ada000001/identity", { method: "PATCH", body: { baseRevision: await revision(), bio: "x".repeat(281) } });
    expect(long.status).toBe(400);
  });

  // Fault detected: an SVG or HTML file renamed .png was stored and served as an image.
  it("accepts PNG, JPEG and WebP by magic bytes only and caps the size", async () => {
    const html = new TextEncoder().encode("<svg onload=alert(1)>");
    const refused = await call("/employees/emp_ada000001/avatar", { method: "PUT", raw: html, headers: { "content-type": "image/png" } });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: { code: "avatar_invalid" } });
    const big = new Uint8Array(FACTORY_AVATAR_MAX_BYTES + 10);
    big.set(PNG);
    expect((await call("/employees/emp_ada000001/avatar", { method: "PUT", raw: big })).status).toBe(413);
    const ok = await call("/employees/emp_ada000001/avatar", { method: "PUT", raw: PNG, headers: { "content-type": "application/octet-stream" } });
    expect(ok.status).toBe(200);
    const { employee } = EmployeeResponseSchema.parse(await ok.json());
    expect(employee.avatar).toMatchObject({ kind: "uploaded", slackReady: true });
  });

  it("serves the avatar to members with its etag and replaces it atomically", async () => {
    await call("/employees/emp_ada000001/avatar", { method: "PUT", raw: PNG });
    const served = await call("/employees/emp_ada000001/avatar", { user: "user_member" });
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    const etag = served.headers.get("etag")!;
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);
    expect((await call("/employees/emp_ada000001/avatar", { headers: { "if-none-match": etag } })).status).toBe(304);
    await call("/employees/emp_ada000001/avatar", { method: "PUT", raw: WEBP });
    const files = await readdir(join(home, FACTORY_AVATAR_DIR));
    expect(files).toEqual(["emp_ada000001.webp"]);
    expect((await call("/employees/emp_ada000001/avatar")).headers.get("content-type")).toBe("image/webp");
    expect((await call("/employees/emp_ada000001/avatar", { headers: { "if-none-match": etag } })).status).toBe(200);
  });

  // Fault detected: a signed-in caller with no project access could read an employee's uploaded image.
  it("refuses the avatar to a signed-in caller with no project access", async () => {
    await call("/employees/emp_ada000001/avatar", { method: "PUT", raw: PNG });
    const outsider = await call("/employees/emp_ada000001/avatar", { user: "user_outsider" });
    expect(outsider.status).toBe(403);
    expect(await outsider.json()).toEqual({ error: { code: "forbidden" } });
    expect((await call("/employees/emp_ada000001/avatar", { user: "user_member" })).status).toBe(200);
  });

  // Fault detected: Slack kept showing a removed avatar, or a failed platform copy failed the upload.
  it("removes the avatar here and on the platform, and keeps an upload whose platform copy failed", async () => {
    platform.putFails = true;
    const uploaded = EmployeeResponseSchema.parse(await (await call("/employees/emp_ada000001/avatar", { method: "PUT", raw: PNG })).json());
    expect(uploaded.employee.avatar).toMatchObject({ kind: "uploaded", slackReady: false });
    platform.putFails = false;
    await call("/employees/emp_ada000001/avatar", { method: "PUT", raw: PNG });
    expect(platform.avatars.has("emp_ada000001")).toBe(true);
    const removed = EmployeeResponseSchema.parse(await (await call("/employees/emp_ada000001/avatar", { method: "DELETE" })).json());
    expect(removed.employee.avatar).toEqual({ kind: "generated" });
    expect(platform.avatars.has("emp_ada000001")).toBe(false);
    expect((await call("/employees/emp_ada000001/avatar")).status).toBe(404);
  });

  it("sets the title at hire", async () => {
    const hire = { clientRequestId: "hire-title01", name: "Lin", title: "Backend engineer", runtimeSlot: "lin", accessSource: "own_login", roles: [{ roleId: "engineer" }] };
    const response = await call("/employees", { method: "POST", body: hire });
    expect(response.status).toBe(201);
    expect(EmployeeResponseSchema.parse(await response.json()).employee.title).toBe("Backend engineer");
  });
});

describe("linked accounts routes", () => {
  // Fault detected: people outside the factory's projects were listed, or a stranger could read the list.
  it("lists the owner and project members with their statuses, never outsiders", async () => {
    const response = await call("/linked-accounts", { user: "user_member" });
    expect(response.status).toBe(200);
    const body = LinkedAccountsResponseSchema.parse(await response.json());
    expect(body.people.map((person) => person.userId)).toEqual([OWNER_ID, "user_member"]);
    expect(body.people[0]).toMatchObject({ role: "owner", name: "Hamed", self: false, canEdit: false, slack: { status: "linked" }, linear: { status: "matched" } });
    expect(body.people[1]).toMatchObject({ role: "member", self: true, canEdit: true, slack: { status: "not_linked" }, github: { status: "not_linked" } });
    expect(body.repos).toEqual(["HamedMP/matrix-os"]);
    expect((await call("/linked-accounts", { user: "user_stranger" })).status).toBe(403);
  });

  it("shows unknown Slack and Linear status when the platform cannot be asked", async () => {
    platform.people = null;
    const body = LinkedAccountsResponseSchema.parse(await (await call("/linked-accounts")).json());
    expect(body.platformReachable).toBe(false);
    expect(body.people).toEqual([expect.objectContaining({ userId: OWNER_ID, slack: { status: "unknown" }, linear: { status: "unknown", displayName: null } })]);
  });

  // Fault detected: a member linked a GitHub login to someone else, or a non-writer login counted as a writer.
  it("lets a person link their own GitHub login, verified for write access", async () => {
    const other = await call(`/linked-accounts/${OWNER_ID}/github`, { method: "PUT", user: "user_member", body: { login: "nima-gh" } });
    expect(other.status).toBe(403);
    const own = await call("/linked-accounts/user_member/github", { method: "PUT", user: "user_member", body: { login: "nima-gh" } });
    expect(own.status).toBe(200);
    expect(LinkedPersonResponseSchema.parse(await own.json()).person.github).toEqual({ status: "writer", login: "nima-gh" });
    const reader = await call(`/linked-accounts/${OWNER_ID}/github`, { method: "PUT", body: { login: "reader" } });
    expect(LinkedPersonResponseSchema.parse(await reader.json()).person.github).toEqual({ status: "no_write", login: "reader" });
    const taken = await call(`/linked-accounts/${OWNER_ID}/github`, { method: "PUT", body: { login: "NIMA-GH" } });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toEqual({ error: { code: "link_taken" } });
    expect((await call("/linked-accounts/user_stranger/github", { method: "PUT", body: { login: "someone" } })).status).toBe(404);
    const cleared = await call("/linked-accounts/user_member/github", { method: "PUT", user: "user_member", body: { login: null } });
    expect(LinkedPersonResponseSchema.parse(await cleared.json()).person.github).toEqual({ status: "not_linked", login: null });
  });

  // Fault detected: a member could pick which Linear user speaks for them.
  it("lets only the owner set a manual Linear user, validated against the workspace", async () => {
    const member = await call("/linked-accounts/user_member/linear", { method: "PUT", user: "user_member", body: { email: "nima@other.example" } });
    expect(member.status).toBe(403);
    const missing = await call("/linked-accounts/user_member/linear", { method: "PUT", body: { email: "nobody@other.example" } });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: { code: "link_not_found" } });
    const set = await call("/linked-accounts/user_member/linear", { method: "PUT", body: { email: "nima@other.example" } });
    expect(LinkedPersonResponseSchema.parse(await set.json()).person.linear).toEqual({ status: "manual", displayName: "Nima N" });
    const cleared = await call("/linked-accounts/user_member/linear", { method: "PUT", body: { email: null } });
    expect(LinkedPersonResponseSchema.parse(await cleared.json()).person.linear).toEqual({ status: "not_matched", displayName: null });
  });

  // Fault detected: an owner removing a member's link while the platform was down saw an error after the change was saved.
  it("answers a saved link removal for a member while the platform cannot be asked", async () => {
    await call("/linked-accounts/user_member/github", { method: "PUT", user: "user_member", body: { login: "nima-gh" } });
    await call("/linked-accounts/user_member/linear", { method: "PUT", body: { email: "nima@other.example" } });
    platform.people = null;
    const github = await call("/linked-accounts/user_member/github", { method: "PUT", body: { login: null } });
    expect(github.status).toBe(200);
    expect(LinkedPersonResponseSchema.parse(await github.json()).person).toMatchObject({ userId: "user_member", github: { status: "not_linked", login: null } });
    const linear = await call("/linked-accounts/user_member/linear", { method: "PUT", body: { email: null } });
    expect(linear.status).toBe(200);
    expect(LinkedPersonResponseSchema.parse(await linear.json()).person).toMatchObject({ userId: "user_member", linear: { status: "unknown", displayName: null } });
  });
});
