import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMatrixClient } from "@matrix-os/client";
import { Hono } from "hono";
import { sql } from "kysely";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createAppOsDispatch } from "../../../packages/gateway/src/app-os/dispatch.js";
import { createAppOsOwnerResolver } from "../../../packages/gateway/src/app-os/owner.js";
import { ChatAgentStore } from "../../../packages/gateway/src/chat/agent-store.js";
import { createOrganizationPrecondition } from "../../../packages/gateway/src/collaboration/organization-precondition.js";
import { createGatewayHostFeatureGate } from "../../../packages/gateway/src/public-api/feature-gate.js";
import { createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { createPublicApiRoutes } from "../../../packages/gateway/src/public-api/routes.js";
import { markAuthContextReady, markDelegatedRunPrincipal, requireRequestPrincipal, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { runStudioV2Modules, STUDIO_V2_MODULES, type StudioV2StartupContext } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { createBotStateDatabase } from "../bots/bot-state-support.js";
import { OWNER } from "./support.js";

const alpha = "org_alpha";
const beta = "org_beta";
const member = "user_member";
const app = new Hono();
const close: Array<() => Promise<void>> = [];
let currentOrgs = new Set([alpha, beta]);
let db: Awaited<ReturnType<typeof createBotStateDatabase>>["db"];
let ids: Record<string, string>;

const env = { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api,studio_v2_rabbits", MATRIX_USER_ID: member, MATRIX_CLERK_USER_ID: OWNER };
const gate = createGatewayHostFeatureGate(env);
const post = (operation: string, input: unknown, headers: Record<string, string> = {}) =>
  app.request(`/api/v1/rabbits.employees.${operation}`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(input),
  });
const client = createMatrixClient({
  platformUrl: "http://platform.test", gatewayUrl: "http://gateway.test", localSlot: "primary",
  auth: { kind: "session" }, fetch: async (input, init) => app.fetch(new Request(input, init)),
});

beforeAll(async () => {
  const instance = await createBotStateDatabase();
  db = instance.db;
  close.unshift(instance.destroy);
  const home = await mkdtemp(join(tmpdir(), "rabbit-org-employees-"));
  close.unshift(() => rm(home, { recursive: true, force: true }));
  const agents = new ChatAgentStore({ homePath: home, db: db as never });
  close.unshift(() => agents.close());
  await agents.bootstrap();
  ids = {};
  for (const name of ["Personal", "Foreign", "Unbound", "Shared", "Unassigned", "Invalid", "First", "Second"]) {
    const agent = await agents.create({ type: "personal", ownerId: OWNER }, {
      name, description: "", instructions: "Help with the inbox.", clientRequestId: `req_org_fixture_${name}`,
      selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" },
    });
    ids[name] = agent.id;
  }
  const rabbitModule = STUDIO_V2_MODULES.find(({ id }) => id === "ws6-rabbits")!;
  const organizationPrecondition = createOrganizationPrecondition({ source: {
    async assertMembership({ actorId, organizationId }) {
      return (actorId === member || actorId === OWNER) && currentOrgs.has(organizationId)
        ? { member: true, expiresAt: "2099-01-01T00:00:00.000Z", aiSubmission: "members", membershipEpoch: "1" }
        : { member: false };
    },
  } });
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, c.req.header("x-fixture-user") ?? member);
    if (c.req.header("x-fixture-delegated")) markDelegatedRunPrincipal(c);
    await next();
  });
  const api = createPublicApiRoutes({
    dispatch: createAppOsDispatch({
      terminal: null, terminalOwnerIds: [],
      operationHandler: createOperationHandlerLookup({ isEnabled: (flag) => gate.isEnabled(flag) }),
    }),
    gate, resolveOwner: createAppOsOwnerResolver(env),
  });
  app.route("/api/v1", api.routes);
  close.unshift(() => api.closeStreams());
  const context = {
    app, env, homePath: home, chatKysely: db, requirePrincipal: requireRequestPrincipal, organizationPrecondition,
  } as unknown as StudioV2StartupContext;
  const startup = await runStudioV2Modules(context, [rabbitModule], { log: () => undefined });
  close.unshift(() => startup.close());
  expect(startup.started).toEqual(["ws6-rabbits"]);
  expect((await app.request("/api/rabbits", { headers: { "x-fixture-user": OWNER } })).status).toBe(200);
});

afterAll(async () => {
  client.dispose();
  for (const stop of close) await stop();
});

async function bindOrganizationFixtures() {
  // An organization producer binds existing records to the org, separately from personal Hatch.
  await sql`UPDATE rabbit_profiles SET role = 'Support', work_identity = '{"email":"help@example.com"}'::jsonb,
    home_dedicated = true, home_computer_id = 'support-computer'
    WHERE owner_id = ${OWNER} AND NOT is_matrix_rabbit`.execute(db);
  await sql`UPDATE rabbit_profiles SET scope = 'org', organization_id = ${alpha}
    WHERE owner_id = ${OWNER} AND rabbit_id IN (${ids.Shared}, ${ids.Unassigned}, ${ids.Invalid}, ${ids.First}, ${ids.Second})`.execute(db);
  await sql`UPDATE rabbit_profiles SET scope = 'org', organization_id = ${beta} WHERE rabbit_id = ${ids.Foreign}`.execute(db);
  await sql`UPDATE rabbit_profiles SET scope = 'org' WHERE rabbit_id = ${ids.Unbound}`.execute(db);
  await sql`UPDATE rabbit_profiles SET home_dedicated = false WHERE rabbit_id = ${ids.Shared}`.execute(db);
  await sql`UPDATE rabbit_profiles SET home_computer_id = NULL WHERE rabbit_id = ${ids.Unassigned}`.execute(db);
  await sql`UPDATE rabbit_profiles SET work_identity = '{"email":"not-an-email","slack":123}'::jsonb WHERE rabbit_id = ${ids.Invalid}`.execute(db);
}

it("filters by selected org and authentic employee status before paging, with matching direct profiles", async () => {
  const before = await post("list", { organizationId: alpha });
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({ ok: true, result: { rabbits: [], nextCursor: null } });
  await bindOrganizationFixtures();
  const allIds = [ids.First, ids.Second, ids.Shared, ids.Unassigned].sort();
  const firstId = allIds[0];
  const employees = client.computer("primary").rabbits.employees;
  const first = await employees.list({ organizationId: alpha, limit: 1 });
  expect(first).toMatchObject({ rabbits: [{ rabbitId: firstId, employee: true }], nextCursor: expect.any(String) });
  const next = await employees.list({ organizationId: alpha, limit: 3, cursor: first.nextCursor! });
  expect(next).toMatchObject({ rabbits: allIds.slice(1).map(rabbitId => ({ rabbitId, employee: true })), nextCursor: null });
  const detail = await employees.profile({ organizationId: alpha, rabbitId: ids.First });
  expect(detail).toMatchObject({ profile: {
    rabbitId: ids.First, scope: "org", role: "Support", employee: true, home: { computerId: "support-computer", dedicated: true },
  } });
  for (const name of ["Personal", "Foreign", "Unbound", "Invalid"]) {
    expect((await post("profile", { organizationId: alpha, rabbitId: ids[name] })).status, name).toBe(404);
  }
  expect((await post("profile", { organizationId: beta, rabbitId: ids.First })).status).toBe(404);
  expect(await (await post("list", { organizationId: beta })).json()).toMatchObject({
    ok: true, result: { rabbits: [{ rabbitId: ids.Foreign }] },
  });
  const personal = await app.request("/api/rabbits", { headers: { "x-fixture-user": OWNER } });
  expect((await personal.json()).rabbits.map(({ name }: { name: string }) => name)).toEqual(["The rabbit", "Personal"]);
  expect((await app.request(`/api/rabbits/${ids.First}/profile`, { headers: { "x-fixture-user": OWNER } })).status).toBe(404);
});

it("refuses both reads when membership is revoked, even with a known employee ID", async () => {
  const before = await post("list", { organizationId: alpha });
  expect(before.status).toBe(200);
  await bindOrganizationFixtures();
  expect((await post("profile", { organizationId: alpha, rabbitId: ids.First })).status).toBe(200);
  currentOrgs = new Set([beta]);
  expect((await post("list", { organizationId: alpha })).status).toBe(404);
  expect((await post("profile", { organizationId: alpha, rabbitId: ids.First })).status).toBe(404);
  expect((await post("profile", { organizationId: beta, rabbitId: ids.Foreign })).status).toBe(200);
  expect((await post("list", { organizationId: beta }, { "x-fixture-delegated": "true" })).status).toBe(403);
  expect((await post("profile", { rabbitId: ids.Foreign })).status).toBe(400);
});

it("previews cost before creating one employee computer, then grants exclusive control until Leave", async () => {
  currentOrgs = new Set([alpha, beta]);
  await bindOrganizationFixtures();
  const subject = { organizationId: alpha, rabbitId: ids.Unassigned! };
  const employee = client.computer("primary").rabbits.employees;
  // Only the record's owner can fund an employee from their personal budget.
  const ownerRequest = (operation: string, input: unknown) => app.request(`/api/v1/rabbits.employees.${operation}`, {
    method: "POST", headers: { "content-type": "application/json", "x-fixture-user": OWNER },
    body: JSON.stringify(input),
  });
  const denied = await post("computer.quote", { ...subject, payer: "owner" });
  expect(denied.status).toBe(403);
  const quote = await ownerRequest("computer.quote", { ...subject, payer: "owner" });
  expect(quote.status).toBe(200);
  const { result: terms } = await quote.json();
  expect(terms).toMatchObject({ provider: "development", currency: "USD", payer: "owner" });
  expect((await employee.profile(subject)).profile.home.computerId).toBeNull();
  const approval = { ...subject, quoteId: terms.quoteId, approved: true };
  expect((await ownerRequest("computer.approve", { ...approval, approved: false })).status).toBe(400);
  const [a,b] = await Promise.all([ownerRequest("computer.approve", approval), ownerRequest("computer.approve", approval)]);
  expect([a.status,b.status]).toEqual([200,200]);
  const { result: machine } = await a.json();
  expect((await b.json()).result).toEqual(machine);
  expect((await employee.profile(subject)).profile.home.computerId).toBe(machine.computerId);
  const ref = { ...subject, computerId: machine.computerId };
  const watch = await ownerRequest("desktop.watch", ref);
  expect(watch.status).toBe(200);
  const { result: desktop } = await watch.json();
  expect(desktop.icons.length).toBeGreaterThan(0);
  const input = { ...ref, icon: desktop.icons[0].path, x: 42, y: 58, revision: desktop.revision };
  expect((await ownerRequest("desktop.move", { ...input, leaseId: crypto.randomUUID() })).status).toBe(403);
  const take = await ownerRequest("desktop.takeControl", ref);
  expect(take.status).toBe(200);
  const { result: { leaseId } } = await take.json();
  expect((await ownerRequest("desktop.takeControl", ref)).status).toBe(409);
  expect((await employee.profile(subject)).profile.pausedUntil).toBeTruthy();
  expect((await ownerRequest("desktop.move", { ...input, leaseId })).status).toBe(200);
  expect((await ownerRequest("desktop.leave", { ...ref, leaseId })).status).toBe(200);
  expect((await employee.profile(subject)).profile.pausedUntil).toBeNull();
  expect((await ownerRequest("desktop.move", { ...input, leaseId })).status).toBe(403);
});

it("lets only the owner assign a personal employee to the selected organization", async () => {
  currentOrgs = new Set([alpha, beta]);
  const rabbitId = ids.Personal!;
  const ref = { organizationId: alpha, rabbitId };
  const rows = await sql<{ revision: number }>`select revision from rabbit_profiles where rabbit_id = ${rabbitId}`.execute(db);
  const input = { ...ref, baseRevision: Number(rows.rows[0]!.revision), confirmed: true };
  expect((await post("assign", input)).status).toBe(404);
  expect((await post("assign", input, { "x-fixture-user": OWNER })).status).toBe(200);
  expect((await post("profile", ref)).status).toBe(200);
  expect((await post("assign", { ...input, organizationId: beta }, { "x-fixture-user": OWNER })).status).toBe(404);
});
