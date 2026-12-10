import { randomUUID } from "node:crypto";
import { createSpawnService } from "../../../packages/gateway/src/agents/spawn-service.js";
import { bindFleetCredit } from "../../../packages/gateway/src/server/funded-ai-services.js";
import { MatrixClientError } from "../../../packages/client/src/errors.js";
import type { Kysely } from "kysely";
import type { ReadPermittedPlacements } from "@matrix-os/contracts/mission-placements";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { registerPublicApi } from "../../../packages/gateway/src/public-api/register.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createApp } from "../../../packages/platform/src/main.js";
import { insertUserMachine } from "../../../packages/platform/src/db.js";
import { issueApiAccessJwt } from "../../../packages/platform/src/api-tokens/exchange.js";
import { createApiTokenRepository } from "../../../packages/platform/src/api-tokens/repository.js";
import { API_TOKEN_CLAIMS_CONTEXT_KEY, verifyApiAccessJwt } from "../../../packages/gateway/src/public-api/token-auth.js";
import { attachPlacementTicket } from "../../../packages/platform/src/public-api/placement-ticket.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "../../platform/platform-db-test-helper.js";
import { stubOrchestrator } from "../../platform/proxy-routing-test-utils.js";
import { createAgentsMissionClient, createMissionHumanTransport } from "../../../packages/client/src/agents/mission-client.js";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createBoardService } from "../../../packages/gateway/src/agents/mission/board-service.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { localFleetSource, registerMissionOperations, type MissionServices } from "../../../packages/gateway/src/agents/mission/operations.js";
import { createPagesService } from "../../../packages/gateway/src/agents/mission/pages-service.js";
import { createRulesService } from "../../../packages/gateway/src/agents/mission/rules-service.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { createAgentsTestDb, OWNER } from "./support.js";

// Fault detected: mission control reachable without both flags or the owner gate, or an app/token
// starting work on another computer, spending money or approving a prompt.
describe("agents mission App OS operations", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  const readCredit = vi.fn();
  const readFleetAccounts = vi.fn();
  let flags = new Set(["studio_v2_agents", "agents_mission_control"]);
  const call = (operation: string, input: unknown, principal: { userId: string; source: string } = { userId: OWNER, source: "jwt" }) =>
    createOperationHandlerLookup({ isEnabled: async (flag) => flags.has(flag) })(operation as never)!(principal as never, input);

  beforeEach(async () => {
    readCredit.mockReset();
    readFleetAccounts.mockReset().mockResolvedValue(null);
    fixture = await createAgentsTestDb();
    flags = new Set(["studio_v2_agents", "agents_mission_control"]);
    const db = fixture.db as unknown as Kysely<MissionDatabase>;
    await bootstrapAgentsDatabase(fixture.db);
    await bootstrapMissionDatabase(db);
    const decisions = { decide: vi.fn(), decideAndStage: vi.fn() };
    const services: MissionServices = {
      ownerId: OWNER,
      board: createBoardService({ db, fleet: localFleetSource("primary") }),
      rules: createRulesService({ db, decisions }),
      pages: createPagesService({ db, decisions, send: vi.fn() }),
    };
    clearOperationHandlers();
    registerMissionOperations({ services: async () => services, readFleetAccounts, ownerIds: [OWNER], managedCredit: bindFleetCredit({ identity: { ownerId: OWNER, machineId: "test-machine", runtimeSlot: "primary" } }, "primary", { getManagedCreditObservation: readCredit }), env: { NODE_ENV: "production" } });
  });
  afterEach(async () => {
    clearOperationHandlers();
    await fixture.close();
  });

  it("uses the platform's same-handle inventory for a mounted Fleet read and a saved two-computer goal", async () => {
    const { db: platformDb } = await createTestPlatformDb();
    const secret = "mission-placement-fixture-only";
    const signingKey = "fixture-only-placement-signing-key".repeat(2);
    const platform = createApp({ db: platformDb, orchestrator: stubOrchestrator(), platformSecret: secret,
      env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api", PLATFORM_JWT_SECRET: signingKey } });
    const gateway = new Hono();
    gateway.use("*", async (c, next) => {
      markAuthContextReady(c);
      const bearer = c.req.header("authorization")?.slice("Bearer ".length);
      if (bearer) {
        const claims = await verifyApiAccessJwt(bearer, { secret: signingKey });
        if (!claims) return c.body(null, 401);
        c.set(API_TOKEN_CLAIMS_CONTEXT_KEY as never, claims as never);
      } else {
        setPlatformVerifiedPrincipal(c, OWNER);
      }
      await next();
    });
    const fetchPlacement = vi.fn<typeof fetch>(async (url, init) => platform.request(new Request(url, init)));
    const api = registerPublicApi(gateway, { terminal: null, terminalOwnerIds: [OWNER], ownerDb: () => fixture.db,
      env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api,studio_v2_agents,agents_mission_control",
        MATRIX_USER_ID: OWNER, MATRIX_HANDLE: "alice", MATRIX_RUNTIME_SLOT: "primary", PLATFORM_INTERNAL_URL: "https://platform.example" },
      fetch: fetchPlacement,
    });
    async function post(name: "agents.fleet.get" | "agents.goals.create" | "agents.goals.list" | "agents.goals.get", body: unknown, token?: string) {
      const path = `/api/v1/${name}`;
      const headers = new Headers({ "content-type": "application/json" });
      if (token) headers.set("authorization", "Bearer " + token);
      else attachPlacementTicket(headers, "POST", path, { handle: "alice", userId: OWNER, source: "auth" },
        { handle: "alice", runtimeSlot: "primary", clerkUserId: OWNER }, secret);
      return gateway.request(path, { method: "POST", headers, body: JSON.stringify(body) });
    }
    try {
      for (const [slot, owner, handle] of [["primary", OWNER, "alice"], ["preview", OWNER, "alice"], ["other", "other_owner", "other"]] as const) {
        await insertUserMachine(platformDb, { machineId: `machine-${slot}`, clerkUserId: owner, handle, runtimeSlot: slot, status: "running",
          provisioningClass: slot === "preview" ? "preview" : "customer", hetznerServerId: 100, publicIPv4: "203.0.113.10",
          imageVersion: "v2026.12.01", serverType: "cpx22", provisionedAt: "2026-12-01T00:00:00.000Z" });
      }
      const fleet = await post("agents.fleet.get", {});
      expect(fleet.status).toBe(200);
      expect(await fleet.json()).toMatchObject({ ok: true, result: { computers: [
        { computerId: "primary", cpuPct: expect.any(Number) }, { computerId: "preview", cpuPct: null, ramPct: null },
      ] } });
      const plan = { clientRequestId: "ee7807f0-846c-4bfd-ab59-48511c596197", title: "Verify both computers",
        computerIds: ["primary", "preview"], specPath: "specs/check.md", specComputerId: "preview",
        agentMix: [{ harness: "codex", count: 1 }], needsYouRouting: "inbox", stopAt: { budgetMinor: null, maxHours: 1 } };
      const id = plan.clientRequestId;
      const named = "1 agent · Main Computer, Additional Computer";
      const counted = "1 agent · 2 computers";
      fetchPlacement.mockClear();
      const created = await post("agents.goals.create", plan);
      expect(created.status).toBe(200);
      expect(await created.json()).toMatchObject({ ok: true, result: { id, subtitle: named } });
      expect(fetchPlacement).toHaveBeenCalledTimes(1);

      async function expectGoalLabels(subtitle: string, token?: string) {
        fetchPlacement.mockClear();
        const list = await post("agents.goals.list", {}, token);
        expect(list.status).toBe(200);
        const page = await list.json();
        expect(page).toMatchObject({ ok: true, result: { goals: [{ id, subtitle }] } });
        if (subtitle === counted) expect(JSON.stringify(page)).not.toContain("Additional Computer");
        expect(fetchPlacement).toHaveBeenCalledTimes(1);
        fetchPlacement.mockClear();
        const detail = await post("agents.goals.get", { goalId: id }, token);
        expect(detail.status).toBe(200);
        const body = await detail.json();
        expect(body).toMatchObject({ ok: true, result: { plan, goal: { id, subtitle } } });
        expect(body.result.context).toContain(subtitle);
        if (subtitle === counted) expect(JSON.stringify(body)).not.toContain("Additional Computer");
        expect(fetchPlacement).toHaveBeenCalledTimes(1);
      }
      // This gateway fixture receives placement tickets only. Both computers are permitted,
      // but it cannot count the workers on the sibling for either operation.
      for (const [operation, selector] of [["agents.goals.list", {}], ["agents.goals.get", { goalId: id }]] as const) {
        fetchPlacement.mockClear();
        const incomplete = await post(operation, selector);
        expect(incomplete.status).toBe(503);
        expect(await incomplete.json()).toMatchObject({ ok: false, error: { code: "unavailable" } });
        expect(fetchPlacement).toHaveBeenCalledTimes(1);
      }
      const repository = createApiTokenRepository(platformDb);
      const { token } = await repository.create(OWNER, { name: "Primary only", bundle: "read_only", computers: ["primary"], expiresInDays: 1 }, "test");
      const access = await issueApiAccessJwt({ secret: signingKey, owner: OWNER, token });
      if (!access) throw new Error("Missing fixture access token");
      await expectGoalLabels(counted, access.accessToken);
      await platformDb.executor.deleteFrom("user_machines").where("machine_id", "=", "machine-preview").execute();
      await expectGoalLabels(counted);
      expect((await post("agents.goals.create", plan)).status).toBe(404);
    } finally {
      await api.close();
      await destroyTestPlatformDb(platformDb);
    }
  });

  it("uses the current caller's permitted slots for Fleet, goal creation and retries", async () => {
    const reader = vi.fn<ReadPermittedPlacements>(async () => ({
      status: "ok" as const,
      rows: [
        { runtimeSlot: "primary", label: "Main Computer", availability: "available" },
        { runtimeSlot: "owned-9a7e0001", label: "QA Laptop", availability: "available" },
      ],
    }));
    const lookup = createOperationHandlerLookup({ isEnabled: async () => true });
    const owner = { userId: OWNER, source: "jwt" as const };
    const fleet = () => lookup("agents.fleet.get")!(owner, {}, undefined, undefined, reader);
    const create = (input: unknown) => lookup("agents.goals.create")!(owner, input, undefined, undefined, reader);
    const plan = {
      title: "Test on the laptop", clientRequestId: "ee7807f0-846c-4bfd-ab59-48511c596199",
      computerIds: ["owned-9a7e0001"], specPath: "specs/check.md", specComputerId: "primary",
      agentMix: [{ harness: "codex", count: 1 }], needsYouRouting: "inbox", stopAt: { budgetMinor: null, maxHours: 1 },
    };
    expect(await fleet()).toMatchObject({ ok: true, result: { computers: [
      { computerId: "primary", name: "Main Computer", cpuPct: expect.any(Number) },
      { computerId: "owned-9a7e0001", name: "QA Laptop", cpuPct: null, ramPct: null, lastSeenAt: null },
    ] } });
    expect(await create(plan)).toMatchObject({ ok: true, result: { id: plan.clientRequestId } });
    reader.mockResolvedValue({ status: "ok", rows: [] });
    expect(await fleet()).toMatchObject({ ok: true, result: { computers: [] } });
    expect(await create(plan)).toMatchObject({ ok: false });
    expect(await create({ ...plan, clientRequestId: "ee7807f0-846c-4bfd-ab59-48511c596198" })).toMatchObject({ ok: false });
  });

  it("falls back only to the local computer for an admitted owner when inventory is unavailable", async () => {
    const owner = { userId: OWNER, source: "jwt" as const };
    const token = { userId: OWNER, source: "api-token" as const };
    const inventory = vi.fn<ReadPermittedPlacements>().mockResolvedValue({ status: "unavailable" });
    const fleet = createOperationHandlerLookup({ isEnabled: async () => true })("agents.fleet.get")!;
    expect(await fleet(owner, {}, undefined, undefined, inventory)).toMatchObject({ ok: true, result: { computers: [{ computerId: "primary" }] } });
    expect(await fleet(token, {}, undefined, undefined, inventory)).toMatchObject({ ok: false });
    inventory.mockResolvedValue({ status: "denied" });
    expect(await fleet(owner, {}, undefined, undefined, inventory)).toMatchObject({ ok: false, error: { code: "denied" } });
    inventory.mockClear();
    expect(await fleet({ ...owner, userId: "another_owner" }, {}, undefined, undefined, inventory)).toMatchObject({ ok: false });
    expect(inventory).not.toHaveBeenCalled();
  });

  it("serves the owner, refuses everyone else, and is unavailable unless both flags are on", async () => {
    expect(await call("agents.goals.list", {})).toMatchObject({ ok: true, result: { program: null, goals: [] } });
    // The primary gateway's fallback name matches the sidebar (3980ea34e0).
    const legacy = await call("agents.fleet.get", {});
    expect(legacy).toMatchObject({ ok: true, result: { computers: [{ name: "Main computer" }], accounts: [] } });
    expect(legacy).not.toHaveProperty("result.accountsSource");
    expect(await call("agents.fleet.get", { includeAccountsSource: true })).toMatchObject({ ok: true, result: { accountsSource: "unavailable" } });
    expect(await call("agents.goals.list", {}, { userId: "someone_else", source: "jwt" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    flags.delete("agents_mission_control");
    expect(await call("agents.goals.list", {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("reports remaining Matrix credit only to the matching owner, and keeps Fleet available when the ledger cannot answer", async () => {
    const current = { usage: { state: "current", remainingMicrousd: 4219999, spentTodayMicrousd: 990000, limitMicrousd: 20000000 } };
    readCredit.mockResolvedValueOnce(current);
    expect(await call("agents.fleet.get", {})).toMatchObject({ result: { creditMinor: 421, creditLimitMinor: null } });
    readCredit.mockResolvedValueOnce({ usage: { ...current.usage, remainingMicrousd: 0 } });
    expect(await call("agents.fleet.get", {})).toMatchObject({ result: { creditMinor: 0 } });
    readCredit.mockResolvedValueOnce({ usage: { ...current.usage, state: "stale" } }).mockRejectedValueOnce(new Error("ledger offline"));
    for (let i = 0; i < 2; i++) expect(await call("agents.fleet.get", {})).toMatchObject({ result: { computers: [{ name: "Main computer" }], creditMinor: null } });
    const dispatch = createOperationHandlerLookup({ isEnabled: async () => true })("agents.fleet.get")!;
    const scopedToken = { userId: OWNER, source: "api-token" as const };
    const owner = { userId: OWNER, source: "jwt" as const };
    const app = { binding: "installed", identity: "example" } as const;
    const permitted: ReadPermittedPlacements = async () => ({
      status: "ok", rows: [{ runtimeSlot: "primary", label: "Main computer", availability: "available" }],
    });
    expect(await dispatch(scopedToken, {})).toMatchObject({ ok: false });
    expect(await dispatch(owner, {}, app as never)).toMatchObject({ ok: false });
    const allowedFleet = { ok: true, result: { computers: [{ computerId: "primary" }], creditMinor: null } };
    expect(await dispatch(scopedToken, {}, undefined, undefined, permitted)).toMatchObject(allowedFleet);
    expect(await dispatch(owner, {}, app as never, undefined, permitted)).toMatchObject(allowedFleet);
    expect(await call("agents.fleet.get", {}, { userId: "another", source: "jwt" })).toMatchObject({ ok: false });
    expect(readCredit).toHaveBeenCalledTimes(4);
    expect(bindFleetCredit({ identity: { ownerId: OWNER, machineId: "test-machine", runtimeSlot: "other" } }, "primary", { getManagedCreditObservation: readCredit })).toBeUndefined();
  });

  it("keeps unavailable account counts out of numeric-only Fleet clients and uses the verified launch member", async () => {
    const accounts = ["seat-a", "seat-b"].map(accountId => ({ accountId, harness: "claude", label: accountId, level: "ok",
      fiveHourPct: null, weeklyPct: null, resetsAt: null, weeklyResetsAt: null, agentCount: null,
      runOutEstimate: null, observedAt: new Date().toISOString(), stale: false }));
    readFleetAccounts.mockResolvedValue(accounts);
    const lookup = createOperationHandlerLookup({ isEnabled: async () => true })("agents.fleet.get")!;
    const owner = { userId: OWNER, source: "jwt" as const };
    const placement = { runtimeSlot: "primary", label: "Main", availability: "available" as const };
    const inventory = vi.fn<ReadPermittedPlacements>().mockResolvedValue({ status: "ok", rows: [placement] });
    const read = (input: Record<string, true>) => lookup(owner, input, undefined, undefined, inventory);
    const modern = { includeAccountsSource: true, includeNullableAgentCounts: true } as const;
    const spawn = createSpawnService({ db: fixture.db, homePath: "/home/matrix", computerId: "primary", runner: {
      async run(input) {
        const ref = { workspaceId: "ws", tabId: input.name };
        input.onStarted?.({ ref, tab: { name: input.name, incarnation: "test-1" }, poolMemberId: input.name === "bound" ? "seat-b" : null });
        return { ref };
      },
    } });
    const launch = (name: string) => spawn.spawn(OWNER, { name, harness: "claude", target: "tab", clientRequestId: randomUUID(),
      labels: { pool_member_id: "seat-a" }, background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" });
    await launch("bound");
    expect(await read({})).toMatchObject({ ok: true, result: { accounts: [{ agentCount: 0 }, { agentCount: 1 }] } });
    await launch("unattributed");
    expect(await read(modern)).toMatchObject({ ok: true, result: { accountsSource: "ok", accounts: [{ agentCount: null }, { agentCount: null }] } });
    for (const input of [{}, { includeAccountsSource: true }] as const) {
      expect(await read(input)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    }
    await fixture.db.updateTable("agent_nodes").set({ state: "finished" }).where("name", "=", "unattributed").execute();
    expect(await read(modern)).toMatchObject({ result: { accounts: [{ agentCount: 0 }, { agentCount: 1 }] } });
    inventory.mockResolvedValue({ status: "ok", rows: [placement, { ...placement, runtimeSlot: "preview" }] });
    expect(await read(modern)).toMatchObject({ result: { accounts: [{ agentCount: null }, { agentCount: null }] } });
    readFleetAccounts.mockClear();
    expect(await lookup({ userId: OWNER, source: "api-token" }, modern, undefined, undefined, inventory)).toMatchObject({
      result: { accountsSource: "unavailable", accounts: [] },
    });
    expect(readFleetAccounts).not.toHaveBeenCalled();
  });

  it("reports a completed owner account read even when the inventory is empty", async () => {
    const row = { accountId: "acct-1", harness: "claude", label: "Personal", level: "warn" as const,
      fiveHourPct: 88, weeklyPct: null, resetsAt: null, weeklyResetsAt: null, agentCount: 1,
      runOutEstimate: null, observedAt: new Date().toISOString(), stale: false };
    const accounts = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([row]);
    const board = createBoardService({ db: fixture.db as unknown as Kysely<MissionDatabase>,
      fleet: { ...localFleetSource("primary"), accounts } });
    expect(await board.fleet(OWNER)).toMatchObject({ accountsSource: "ok", accounts: [] });
    expect(await board.fleet(OWNER)).toMatchObject({ accountsSource: "ok", accounts: [row], warning: true });
    expect(accounts.mock.calls).toEqual([[OWNER], [OWNER]]);
  });

  it("creates a named Board program before its first goal and retains the selected-computer spec on retry", async () => {
    const clientRequestId = "c02863d2-8b12-4001-9955-cdc50367fc20";
    const request = { name: "Release checks", clientRequestId, specPath: "specs/release/plan.md" };
    const create = (input: typeof request) => call("agents.programs.create", input);
    const [left, right] = await Promise.all([create(request), create(request)]);
    expect(left).toEqual(right);
    expect(left).toMatchObject({ ok: true, result: { name: request.name, specPath: request.specPath, specComputerId: "primary" } });
    if (!left.ok) throw new Error("Program creation failed");
    const { id } = left.result as { id: string };
    expect(await call("agents.goals.list", { programId: id })).toMatchObject({ result: {
      program: { id, name: "Release checks", goalCount: 0, agentCount: 0 }, goals: [],
    } });
    expect(await create({ ...request, specPath: "specs/changed.md" })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await call("agents.programs.create", request, { userId: "unrelated", source: "jwt" })).toMatchObject({ ok: false });
    expect(await call("agents.goals.create", { programId: id, title: "Verify", clientRequestId: "2b74fe17-f4cf-4952-83d6-e1b906873886",
      computerIds: ["primary"], agentMix: [{ harness: "claude", count: 1 }], needsYouRouting: "inbox",
      stopAt: { budgetMinor: null, maxHours: 1 } })).toMatchObject({ ok: true, result: { title: "Verify", specPath: request.specPath } });
    expect(await call("agents.goals.list", { programId: id })).toMatchObject({ result: {
      program: { id, name: "Release checks", goalCount: 1 }, goals: [{ title: "Verify" }],
    } });
    expect(await call("agents.goals.get", { goalId: "2b74fe17-f4cf-4952-83d6-e1b906873886" })).toMatchObject({
      result: { plan: { programId: id, specPath: request.specPath, specComputerId: "primary" } },
    });
    expect(await create(request)).toEqual(left);
  });

  it("creates a durable Board goal, preserves its complete plan, and binds retries to that intent", async () => {
    const programId = "30fa9f49-fce7-498c-843e-c1cbabadc808";
    await fixture.db.insertInto("agent_spaces").values({ id: programId, owner_id: OWNER, name: "Release",
      project_id: null, archived_at: null, created_at: new Date(), revision: 1 }).execute();
    const input = {
      programId, clientRequestId: "ee7807f0-846c-4bfd-ab59-48511c596166", title: "Verify launch",
      specPath: "specs/launch.md", specComputerId: "primary", computerIds: ["primary"], plannedLayers: 2,
      repo: "owner/repo", agentMix: [{ harness: "codex", count: 2 }], needsYouRouting: "inbox_phone", stopAt: { budgetMinor: 2500, maxHours: 4 },
    };
    const create = (body: typeof input) => call("agents.goals.create", body);
    expect(await call("agents.goals.create", input, { userId: "elsewhere", source: "jwt" })).toMatchObject({ ok: false });
    expect(await create({ ...input, computerIds: ["other"] })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await create({ ...input, specComputerId: "other" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await create({ ...input, programId: "unknown" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    const [first, retry] = await Promise.all([create(input), create(input)]);
    expect(first).toMatchObject({ ok: true, result: { id: input.clientRequestId, subtitle: "2 agents · Main computer", agentCount: 0, layersPlanned: 2 } });
    expect(retry).toEqual(first);
    expect(await call("agents.goals.create", { ...input, programId: undefined })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await create({ ...input, stopAt: { budgetMinor: 5000, maxHours: 8 } })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await call("agents.goals.list", { programId })).toMatchObject({ result: { program: { name: "Release", goalCount: 1 } } });
    expect(await call("agents.goals.get", { goalId: input.clientRequestId })).toMatchObject({ result: { plan: input, children: [] } });
  });

  it("describes older planned goals with their owner’s computer names and preserves reported subtitles", async () => {
    const db = fixture.db as unknown as Kysely<MissionDatabase>;
    const local = localFleetSource("primary");
    const [main] = await local.computers(OWNER);
    const computers = vi.fn().mockResolvedValue([main, { ...main, computerId: "slot-b", name: "QA Laptop" }]);
    const board = createBoardService({ db, fleet: { ...local, computers } });
    const input = {
      clientRequestId: "95d17546-14e2-48ba-b8ee-d02dedbe156a", title: "Verify launch",
      computerIds: ["slot-b", "primary"], agentMix: [{ harness: "claude" as const, count: 1 }, { harness: "codex" as const, count: 2 }],
      needsYouRouting: "inbox" as const, stopAt: { budgetMinor: null, maxHours: 1 },
    };
    const goal = await board.createGoal(OWNER, input);
    expect(goal).toMatchObject({ subtitle: "3 agents · QA Laptop, Main computer", agentCount: 0 });
    await db.updateTable("mission_goals").set({ subtitle: "" }).where("id", "=", goal.id).execute();
    expect((await board.listGoals(OWNER, {})).goals[0]?.subtitle).toBe(goal.subtitle);
    expect((await board.getGoal(OWNER, goal.id)).context).toContain(goal.subtitle);
    computers.mockResolvedValueOnce([main, { ...main, computerId: "slot-b", name: "QA Laptop renamed" }]);
    expect((await board.listGoals(OWNER, {})).goals[0]?.subtitle).toBe("3 agents · QA Laptop renamed, Main computer");
    computers.mockResolvedValue([]);
    expect((await board.listGoals(OWNER, {})).goals[0]?.subtitle).toBe("3 agents · 2 computers");
    computers.mockRejectedValueOnce(new Error("offline"));
    expect((await board.getGoal(OWNER, goal.id)).goal.subtitle).toBe("3 agents · 2 computers");
    await db.updateTable("mission_goals").set({ subtitle: "Release team · Stack B" }).where("id", "=", goal.id).execute();
    computers.mockClear();
    expect((await board.getGoal(OWNER, goal.id)).goal.subtitle).toBe("Release team · Stack B");
    expect(computers).not.toHaveBeenCalled();
  });

  it("files concurrent first goals under one private My goals program and replays a lost reply", async () => {
    const input = {
      clientRequestId: "ee7807f0-846c-4bfd-ab59-48511c596166", title: "Verify launch",
      computerIds: ["primary"], agentMix: [{ harness: "codex" as const, count: 1 }],
      needsYouRouting: "inbox" as const, stopAt: { budgetMinor: null, maxHours: 1 },
    };
    const create = (body: typeof input) => call("agents.goals.create", body);
    expect(await create({ ...input, computerIds: ["missing"] })).toMatchObject({ ok: false });
    expect(await fixture.db.selectFrom("agent_spaces").select("id").execute()).toHaveLength(0);
    const second = { ...input, clientRequestId: "006303da-d869-4fec-ab0d-2ae504950c4c", title: "Check docs" };
    const [first, retry, another] = await Promise.all([create(input), create(input), create(second)]);
    expect(first).toMatchObject({ ok: true, result: { id: input.clientRequestId } });
    expect(retry).toEqual(first);
    expect(another).toMatchObject({ ok: true });
    const [space] = await fixture.db.selectFrom("agent_spaces").selectAll().where("owner_id", "=", OWNER).execute();
    expect(space).toMatchObject({ name: "My goals" });
    expect(await call("agents.goals.list", {})).toMatchObject({ result: {
      programs: [{ id: space!.id, name: "My goals", goalCount: 2 }], program: { id: space!.id },
    } });
    expect(await call("agents.goals.get", { goalId: input.clientRequestId })).toMatchObject({ result: { plan: { ...input, programId: space!.id } } });
    expect(await create({ ...input, title: "Changed after submission" })).toMatchObject({ ok: false, error: { code: "conflict" } });

    const fleet = localFleetSource("primary");
    const [primary] = await fleet.computers(OWNER);
    const reopened = createBoardService({ db: fixture.db as unknown as Kysely<MissionDatabase>,
      fleet: { ...fleet, computers: async () => [primary!, { ...primary!, computerId: "build" }] } });
    expect((await reopened.createGoal(OWNER, input)).id).toBe(input.clientRequestId);
    await expect(reopened.createGoal("another_owner", { ...input, programId: space!.id })).rejects.toMatchObject({ code: "not_found" });
    await reopened.createGoal("another_owner", { ...input, computerIds: ["primary", "build"] });
    await reopened.createGoal("another_owner", second);
    const other = await reopened.listGoals("another_owner", {});
    expect(other.program).toMatchObject({ name: "My goals", goalCount: 2, computerCount: 2 });
    expect(other.program!.id).not.toBe(space!.id);
    expect(await fixture.db.selectFrom("agent_spaces").select("id").execute()).toHaveLength(2);
  });

  it("keeps approve-scoped operations to an interactive owner session and maps errors to App OS codes", async () => {
    const token = { userId: OWNER, source: "api-token" };
    const move = { nodeIds: ["n1"], to: { harness: "codex", accountId: "a" }, clientRequestId: "6f1c3b9e-2b7a-4c1e-9d55-1b2a3c4d5e6f" };
    expect(await call("agents.moves.start", move, token)).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await call("agents.capacity.createJobComputer", { quoteId: "q", clientRequestId: move.clientRequestId }, token)).toMatchObject({ ok: false, error: { code: "denied" } });
    // Human-only acts are served on /api/agents/mission/* (browser proof); a JWT on the App OS path is refused.
    expect(await call("agents.moves.start", move)).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await call("agents.goals.get", { goalId: "nope" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("createAgentsMissionClient", () => {
  it("preserves explicit Fleet account status and reads older gateway snapshots", async () => {
    const get = vi.fn();
    const client = createAgentsMissionClient({ agents: { fleet: { get } } } as never);
    for (const [wire, expected] of [
      [{ accounts: [] }, "unavailable"],
      [{ accounts: [{ accountId: "known" }] }, "ok"],
      [{ accounts: [], accountsSource: "ok" }, "ok"],
    ] as const) {
      get.mockResolvedValueOnce({ computers: [], ...wire });
      expect(await client.fleet.get()).toMatchObject({ ...wire, accountsSource: expected });
    }
  });

  it("requests the account status, retries the read on an older gateway, and propagates denials", async () => {
    const get = vi.fn().mockRejectedValueOnce(new MatrixClientError("invalid_request"))
      .mockRejectedValueOnce(new MatrixClientError("invalid_request")).mockResolvedValueOnce({ computers: [], accounts: [] });
    const adapter = createAgentsMissionClient({ agents: { fleet: { get } } } as never);
    const options = { signal: new AbortController().signal };
    expect(await adapter.fleet.get(options)).toMatchObject({ accountsSource: "unavailable" });
    expect(get.mock.calls).toEqual([[{ includeAccountsSource: true, includeNullableAgentCounts: true }, options], [{ includeAccountsSource: true }, options], [{}, options]]);
    get.mockClear().mockRejectedValueOnce(new MatrixClientError("denied"));
    await expect(adapter.fleet.get(options)).rejects.toMatchObject({ code: "denied" });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("labels the local load sample from its bound inventory row without changing its goal target", async () => {
    const [row] = await localFleetSource("studio-dev").computers(OWNER);
    expect(row).toMatchObject({ computerId: "studio-dev", name: "Main computer" });
    const fleet = { computers: [row!], accounts: [], limits: [], perAgent: [] };
    const get = vi.fn().mockResolvedValue(fleet);
    const inventory = vi.fn<() => { handle: string; label: string } | null>()
      .mockReturnValue({ handle: "studio-dev", label: "QA Mac Mini" });
    const client = createAgentsMissionClient({ agents: { fleet: { get } } } as never, undefined, inventory);
    const read = () => client.fleet.get().then(result => result.computers);
    expect(await read()).toEqual([{ ...row, name: "QA Mac Mini" }]);
    inventory.mockReturnValue({ handle: "studio-dev", label: "Preview Computer" });
    expect(await read()).toEqual([{ ...row, name: "Preview computer" }]);
    // Never use a later owner or slot's name for an in-flight health read.
    const pending = read();
    inventory.mockReturnValue({ handle: "studio-dev", label: "Different slot" });
    expect(await pending).toEqual([row]);
    inventory.mockReturnValue({ handle: "other", label: "Someone else's computer" });
    expect(await read()).toEqual([row]);
    inventory.mockReturnValue(null);
    expect(await read()).toEqual([row]);
  });

  it("adapts the generated agents namespace, unwrapping list results, once per client", async () => {
    const agents = {
      moves: { list: vi.fn().mockResolvedValue({ moves: [{ id: "m1" }] }) },
      refs: { search: vi.fn().mockResolvedValue({ targets: [{ label: "x" }] }) },
      heavyQueue: { list: vi.fn().mockResolvedValue({ items: [] }) },
    };
    const computer = { agents } as never;
    const client = createAgentsMissionClient(computer);
    expect(createAgentsMissionClient(computer)).toBe(client);
    expect(await client.moves.list()).toEqual([{ id: "m1" }]);
    expect(await client.refs.search({ q: "ws9" })).toEqual([{ label: "x" }]);
    expect(agents.refs.search).toHaveBeenCalledWith({ q: "ws9" }, undefined);
  });

  // Fault: a human-only act sent over the App OS path, or a gateway error shown as text.
  it("sends human-only acts to the agents routes, fails closed without a transport, and maps errors to codes", async () => {
    const approvalId = "6f1c3b9e-2b7a-4c1e-9d55-1b2a3c4d5e6f";
    await expect(createAgentsMissionClient({ agents: {} } as never).activity.decide({ approvalId, decision: "deny" })).rejects.toThrow("unavailable");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ result: { decided: true } }), { status: 200 }));
    const client = createAgentsMissionClient({ agents: {} } as never, createMissionHumanTransport({ fetch: fetchMock as never }));
    expect(await client.activity.decide({ approvalId, decision: "deny" })).toEqual({ decided: true });
    expect(fetchMock).toHaveBeenCalledWith("/api/agents/mission/activity/decide", expect.objectContaining({ method: "POST", credentials: "include" }));
    const refused = createMissionHumanTransport({ fetch: (async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 })) as never });
    await expect(refused("activity/decide", {})).rejects.toThrow("denied");
  });
});
