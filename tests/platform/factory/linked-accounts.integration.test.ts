/**
 * Linked accounts (spec 2730 "Who can do what"): the owner's main computer
 * learns who in the owner's organizations linked Slack and matches a Linear
 * user, looks up a Linear user for a manual link, and checks a GitHub login's
 * permission on its own linked repos. No emails leave the platform.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PlatformLinkedAccountsResponseSchema } from "@matrix-os/contracts/factory/client";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import type { LinearPeople } from "../../../packages/platform/src/factory/linear/people.js";
import {
  createFactoryLinkedAccountRoutes, createOrganizationPeopleDirectory, type FactoryLinkedAccountsDeps,
} from "../../../packages/platform/src/factory/linked-accounts.js";
import { ADA, MAIN, SECRET, createFactoryPlatformDb, destroyTestPlatformDb, insertMachine, runtimeHeaders, runtimeTokenFor, type MachineSpec } from "./fixtures.js";

let db: PlatformDB;
let permissionCalls: Array<{ repo: string; login: string }>;

const linear: LinearPeople = {
  async statusFor(_owner, people) {
    return new Map(people.map((person) => [person.actorId, person.email === "nima@example.com"
      ? { status: "matched" as const, displayName: "Nima N" } : { status: "not_matched" as const, displayName: null }]));
  },
  async lookup(_owner, email) {
    if (email === "nima@example.com") return { kind: "found", organizationId: "org-lin", linearUserId: "lin-nima", displayName: "Nima N" };
    if (email === "down@example.com") return { kind: "unavailable" };
    return { kind: "not_found" };
  },
};

function build(overrides: Partial<FactoryLinkedAccountsDeps> = {}) {
  return createFactoryLinkedAccountRoutes({
    db, platformSecret: SECRET,
    people: async () => [
      { actorId: "user_owner", displayName: "Hamed", email: "hamed@example.com", organizationIds: ["org_a"] },
      { actorId: "user_nima", displayName: "Nima", email: "nima@example.com", organizationIds: ["org_a"] },
      { actorId: "user_nima", displayName: "Nima again", email: "nima@example.com", organizationIds: ["org_a"] },
      { actorId: "not a user id", displayName: "Bad", email: null, organizationIds: [] },
    ],
    slackLinked: async ({ people }) => new Set(people.filter((person) => person.actorId === "user_nima" && person.organizationIds.includes("org_a")).map((person) => person.actorId)),
    linear,
    github: { async permission(source, author) { permissionCalls.push({ repo: source.repo, login: author.login }); return author.login === "nima-gh" ? "write" : "read"; } },
    findRepo: async (repo) => (repo.toLowerCase() === "hamedmp/matrix-os"
      ? { ownerClerkUserId: "user_owner", repo: "HamedMP/matrix-os", installationId: 42 }
      : repo.toLowerCase() === "bob/app" ? { ownerClerkUserId: "user_bob", repo: "bob/app", installationId: 7 } : undefined),
    log: () => undefined,
    ...overrides,
  });
}

function call(app: ReturnType<typeof build>["app"], path: string, body?: unknown, spec: MachineSpec = MAIN) {
  return app.request(path, {
    method: body === undefined ? "GET" : "POST", headers: runtimeHeaders(spec, runtimeTokenFor(spec)),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(async () => {
  db = await createFactoryPlatformDb();
  await insertMachine(db, MAIN);
  await insertMachine(db, ADA);
  permissionCalls = [];
});
afterEach(async () => { await destroyTestPlatformDb(db); });

describe("linked accounts", () => {
  // Fault detected: Control Tower could not show who can steer from Slack and Linear, or emails leaked.
  it("lists the owner's people with Slack and Linear status and no emails", async () => {
    const response = await call(build().app, "/internal/factory/linked-accounts");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = PlatformLinkedAccountsResponseSchema.parse(await response.json());
    expect(body.people).toEqual([
      { actorId: "user_owner", displayName: "Hamed", slack: { linked: false }, linear: { status: "not_matched", displayName: null } },
      { actorId: "user_nima", displayName: "Nima", slack: { linked: true }, linear: { status: "matched", displayName: "Nima N" } },
    ]);
    expect(JSON.stringify(body)).not.toContain("@example.com");
  });

  it("reports Linear as not connected and Slack as unlinked when they are not configured", async () => {
    const body = await (await call(build({ linear: null, slackLinked: null }).app, "/internal/factory/linked-accounts")).json() as { people: Array<{ slack: unknown; linear: unknown }> };
    expect(body.people[1]).toMatchObject({ slack: { linked: false }, linear: { status: "not_connected", displayName: null } });
  });

  // Fault detected: an employee computer or a forged token could read the owner's team.
  it("answers only the owner's main computer", async () => {
    const app = build().app;
    expect((await call(app, "/internal/factory/linked-accounts", undefined, ADA)).status).toBe(403);
    const forged = await app.request("/internal/factory/linked-accounts", { headers: runtimeHeaders(MAIN, "f".repeat(64)) });
    expect(forged.status).toBe(401);
  });

  it("looks up one Linear user by email with stable error codes", async () => {
    const app = build().app;
    const found = await call(app, "/internal/factory/linear/user-lookup", { email: "nima@example.com" });
    expect(await found.json()).toEqual({ organizationId: "org-lin", linearUserId: "lin-nima", displayName: "Nima N" });
    const missing = await call(app, "/internal/factory/linear/user-lookup", { email: "who@example.com" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: { code: "link_not_found" } });
    expect((await call(app, "/internal/factory/linear/user-lookup", { email: "down@example.com" })).status).toBe(503);
    expect((await call(app, "/internal/factory/linear/user-lookup", { email: "not-an-email" })).status).toBe(400);
    expect((await call(build({ linear: null }).app, "/internal/factory/linear/user-lookup", { email: "nima@example.com" })).status).toBe(503);
  });

  // Fault detected: a main computer could probe permissions on repos it does not own.
  it("checks GitHub permission only on the owner's linked repos", async () => {
    const app = build().app;
    const writer = await call(app, "/internal/factory/github/permission", { repo: "HamedMP/matrix-os", login: "nima-gh" });
    expect(await writer.json()).toEqual({ permission: "write" });
    expect((await call(app, "/internal/factory/github/permission", { repo: "bob/app", login: "nima-gh" })).status).toBe(404);
    expect((await call(app, "/internal/factory/github/permission", { repo: "nobody/repo", login: "nima-gh" })).status).toBe(404);
    expect((await call(app, "/internal/factory/github/permission", { repo: "HamedMP/matrix-os", login: "bad login!" })).status).toBe(400);
    expect(permissionCalls).toEqual([{ repo: "HamedMP/matrix-os", login: "nima-gh" }]);
    expect((await call(build({ github: null }).app, "/internal/factory/github/permission", { repo: "HamedMP/matrix-os", login: "x" })).status).toBe(503);
  });

  it("rate limits per machine", async () => {
    const routes = build();
    for (let i = 0; i < 240; i += 1) routes.limiter.take(MAIN.machineId, Date.now());
    const limited = await call(routes.app, "/internal/factory/linked-accounts");
    expect(limited.status).toBe(429);
  });
});

describe("organization people directory", () => {
  it("puts the owner first, dedupes across organizations and pages, and fills the owner's email", async () => {
    const pages: Record<string, Array<{ members: Array<{ actorId: string; displayName: string | null; email: string | null }>; nextActorId?: string }>> = {
      org_a: [{ members: [{ actorId: "user_a", displayName: "A", email: "a@x.com" }], nextActorId: "user_a" }, { members: [{ actorId: "user_b", displayName: "B", email: null }] }],
      org_b: [{ members: [{ actorId: "user_a", displayName: "A2", email: null }, { actorId: "user_owner", displayName: "Owner", email: null }] }],
    };
    const directory = createOrganizationPeopleDirectory({
      listOrganizationIds: async () => ["org_a", "org_b"],
      isCurrentMember: async () => true,
      listMembers: async (org, page) => pages[org]![page.afterActorId ? 1 : 0]!,
      ownerEmail: async () => "owner@x.com",
    });
    expect(await directory("user_owner")).toEqual([
      { actorId: "user_owner", displayName: "Owner", email: "owner@x.com", organizationIds: ["org_b"] },
      { actorId: "user_a", displayName: "A", email: "a@x.com", organizationIds: ["org_a", "org_b"] },
      { actorId: "user_b", displayName: "B", email: null, organizationIds: ["org_a"] },
    ]);
  });

  // Fault detected: a removed owner whose removal webhook was late or lost kept reading an organization's roster
  // (names, Slack and Linear status) from stored memberships that the organization routes already refuse.
  it("lists only organizations the owner is still a current member of", async () => {
    const checked: Array<{ organizationId: string; actorId: string }> = [];
    const listed: string[] = [];
    const directory = createOrganizationPeopleDirectory({
      listOrganizationIds: async () => ["org_kept", "org_left"],
      isCurrentMember: async (input) => { checked.push(input); return input.organizationId === "org_kept"; },
      listMembers: async (org) => {
        listed.push(org);
        return { members: [{ actorId: "user_owner", displayName: "Owner", email: null }, { actorId: `user_${org}`, displayName: org, email: null }] };
      },
      ownerEmail: async () => null,
    });
    expect(await directory("user_owner")).toEqual([
      { actorId: "user_owner", displayName: "Owner", email: null, organizationIds: ["org_kept"] },
      { actorId: "user_org_kept", displayName: "org_kept", email: null, organizationIds: ["org_kept"] },
    ]);
    expect(listed).toEqual(["org_kept"]);
    expect(checked).toEqual([{ organizationId: "org_kept", actorId: "user_owner" }, { organizationId: "org_left", actorId: "user_owner" }]);
  });
});
