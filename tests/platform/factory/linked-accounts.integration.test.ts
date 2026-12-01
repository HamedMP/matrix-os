/**
 * Linked accounts (spec 2730 "Who can do what"): the owner's main computer
 * learns who in the owner's organizations linked Slack and matches a Linear
 * user, looks up a Linear user for a manual link, and checks a GitHub login's
 * permission on its own linked repos. No emails leave the platform.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FACTORY_LINKED_ACTORS_LIMIT, PlatformLinkedAccountsResponseSchema } from "@matrix-os/contracts/factory/client";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import type { LinearPeople } from "../../../packages/platform/src/factory/linear/people.js";
import {
  createFactoryLinkedAccountRoutes, createOrganizationPeopleDirectory, createOwnerOnlyPeopleDirectory, type FactoryLinkedAccountsDeps,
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
      listMemberships: async () => [],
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
      listMemberships: async () => [],
    });
    expect(await directory("user_owner")).toEqual([
      { actorId: "user_owner", displayName: "Owner", email: null, organizationIds: ["org_kept"] },
      { actorId: "user_org_kept", displayName: "org_kept", email: null, organizationIds: ["org_kept"] },
    ]);
    expect(listed).toEqual(["org_kept"]);
    expect(checked).toEqual([{ organizationId: "org_kept", actorId: "user_owner" }, { organizationId: "org_left", actorId: "user_owner" }]);
  });

  // Fault detected: one stale membership whose Clerk reconcile was slow made the whole listing miss the gateway's
  // ten-second limit, so Control Tower lost every person (and every Slack/Linear status) instead of one organization.
  it("bounds the membership checks and lists only organizations whose check finished in time", async () => {
    const slow = new Promise<boolean>((resolve) => { setTimeout(() => resolve(true), 400); });
    const directory = createOrganizationPeopleDirectory({
      listOrganizationIds: async () => ["org_fast", "org_slow", "org_broken"],
      isCurrentMember: async (input) => {
        if (input.organizationId === "org_broken") throw new Error("upstream");
        return input.organizationId === "org_fast" ? true : slow;
      },
      listMembers: async (org) => ({ members: [{ actorId: `user_${org}`, displayName: org, email: null }] }),
      ownerEmail: async () => null,
      listMemberships: async () => [],
    }, { checkBudgetMs: 50, log: () => undefined });
    const started = Date.now();
    expect(await directory("user_owner")).toEqual([
      { actorId: "user_owner", displayName: null, email: null, organizationIds: [] },
      { actorId: "user_org_fast", displayName: "org_fast", email: null, organizationIds: ["org_fast"] },
    ]);
    expect(Date.now() - started).toBeLessThan(350);
  });

  // Fault detected: an owner email missing from the roster was fetched from Clerk (10 s timeout) after the membership
  // checks and before the separate Linear wait, so a slow fetch pushed the listing past the gateway's ten-second limit
  // and Control Tower lost every person and every Slack/Linear status instead of only the owner's Linear match.
  it("fetches a missing owner email within the listing's shared budget and lists the roster without it when time runs out", async () => {
    const logs: string[] = [];
    let lateEmail: (() => void) | undefined;
    const directory = createOrganizationPeopleDirectory({
      listOrganizationIds: async () => ["org_a"],
      isCurrentMember: () => new Promise<boolean>((resolve) => { setTimeout(() => resolve(true), 150); }),
      listMembers: async () => ({ members: [{ actorId: "user_owner", displayName: "Owner", email: null }, { actorId: "user_a", displayName: "A", email: "a@x.com" }] }),
      listMemberships: async () => [],
      ownerEmail: () => new Promise<string | null>((_resolve, reject) => { lateEmail = () => reject(new Error("clerk")); setTimeout(() => lateEmail?.(), 400); }),
    }, { checkBudgetMs: 250, log: (message) => logs.push(message) });
    const started = Date.now();
    expect(await directory("user_owner")).toEqual([
      { actorId: "user_owner", displayName: "Owner", email: null, organizationIds: ["org_a"] },
      { actorId: "user_a", displayName: "A", email: "a@x.com", organizationIds: ["org_a"] },
    ]);
    expect(Date.now() - started).toBeLessThan(350);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    expect(logs.some((message) => message.includes("owner email lookup failed"))).toBe(true);
  });

  it("lists the owner alone with an email fetched within the budget, or none when the fetch is slow", async () => {
    expect(await createOwnerOnlyPeopleDirectory(async () => "owner@x.com", { checkBudgetMs: 50 })("user_owner"))
      .toEqual([{ actorId: "user_owner", displayName: null, email: "owner@x.com", organizationIds: [] }]);
    const started = Date.now();
    const slow = createOwnerOnlyPeopleDirectory(() => new Promise((resolve) => { setTimeout(() => resolve("late@x.com"), 400); }), { checkBudgetMs: 50, log: () => undefined });
    expect(await slow("user_owner")).toEqual([{ actorId: "user_owner", displayName: null, email: null, organizationIds: [] }]);
    expect(Date.now() - started).toBeLessThan(300);
  });

  // Fault detected: once the first organization filled the people limit, later organizations were never read, so a
  // listed person whose Slack link lives in one of them (or the owner) showed as unlinked though the link worked.
  it("collects every checked organization's memberships for the listed people after the people limit is reached", async () => {
    const big = Array.from({ length: FACTORY_LINKED_ACTORS_LIMIT + 150 }, (_, index) => ({ actorId: `user_${String(index).padStart(3, "0")}`, displayName: null, email: null }));
    const asked: Array<{ organizationIds: string[]; actorIds: string[] }> = [];
    const directory = createOrganizationPeopleDirectory({
      listOrganizationIds: async () => ["org_a", "org_b"],
      isCurrentMember: async () => true,
      listMembers: async (org, page) => {
        if (org !== "org_a") return { members: [{ actorId: "user_001", displayName: null, email: null }, { actorId: "user_999", displayName: null, email: null }] };
        const start = page.afterActorId ? big.findIndex((m) => m.actorId === page.afterActorId) + 1 : 0;
        const members = big.slice(start, start + page.limit);
        return start + page.limit < big.length ? { members, nextActorId: members.at(-1)!.actorId } : { members };
      },
      ownerEmail: async () => null,
      listMemberships: async (input) => {
        asked.push({ organizationIds: [...input.organizationIds], actorIds: [...input.actorIds] });
        return [
          { organizationId: "org_b", actorId: "user_001" }, { organizationId: "org_b", actorId: "user_owner" },
          { organizationId: "org_a", actorId: "user_001" }, { organizationId: "org_b", actorId: "user_999" },
        ];
      },
    });
    const people = await directory("user_owner");
    expect(people).toHaveLength(FACTORY_LINKED_ACTORS_LIMIT);
    expect(people[0]).toEqual({ actorId: "user_owner", displayName: null, email: null, organizationIds: ["org_b"] });
    expect(people.find((person) => person.actorId === "user_001")?.organizationIds).toEqual(["org_a", "org_b"]);
    expect(people.some((person) => person.actorId === "user_999")).toBe(false);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.organizationIds).toEqual(["org_a", "org_b"]);
    expect(asked[0]!.actorIds).toHaveLength(FACTORY_LINKED_ACTORS_LIMIT);
    expect(asked[0]!.actorIds[0]).toBe("user_owner");
  });
});
