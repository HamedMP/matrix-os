import { afterAll, beforeAll, expect, it } from "vitest";
import { sql } from "kysely";
import { desktopMoveSignature } from "@matrix-os/contracts/work-computer-host";
import type { DesktopMove } from "@matrix-os/contracts/work-computers";
import { assignedDesktopInput } from "../../../packages/gateway/src/work-computers/desktop-input.js";
import { EmployeeComputerService } from "../../../packages/gateway/src/work-computers/employee-service.js";
import { developmentWorkComputerProvider } from "../../../packages/gateway/src/work-computers/provider.js";
import { OsViewStateRepository } from "../../../packages/gateway/src/os-view-state/repository.js";
import { createBotStateDatabase } from "../bots/bot-state-support.js";
import { createRabbitHarness, OWNER } from "./support.js";

const organizationId = "org_development";
const machineId = crypto.randomUUID();
const otherMachine = crypto.randomUUID();
const env = { MATRIX_CLERK_USER_ID: OWNER, MATRIX_MACHINE_ID: machineId, MATRIX_RUNTIME_SLOT: "workstation", UPGRADE_TOKEN: "fixture".repeat(12) };
let harness: Awaited<ReturnType<typeof createRabbitHarness>>;
let desktop: OsViewStateRepository;
let destination: Awaited<ReturnType<typeof createBotStateDatabase>>;
let rabbitId: string;
beforeAll(async () => {
  harness = await createRabbitHarness();
  rabbitId = (await harness.createAgent(OWNER, "Support", 1)).id;
  expect((await harness.request("/api/rabbits")).status).toBe(200);
  await sql`UPDATE rabbit_profiles SET scope='org', organization_id=${organizationId}, role='Support', work_identity='{"slack":"@support"}'::jsonb,
    home_dedicated=true, home_computer_id='computer:workstation' WHERE owner_id=${OWNER} AND rabbit_id=${rabbitId}`.execute(harness.db);
  destination = await createBotStateDatabase();
  desktop = new OsViewStateRepository(destination.db as never);
  await desktop.bootstrap();
});
afterAll(async () => { await destination?.destroy(); await harness?.close(); });

it("a controlled move reaches the selected machine's persisted desktop and Leave stops further input", async () => {
  const receive = assignedDesktopInput(env, desktop, async () => true);
  let dispatches = 0;
  async function deliver(input: DesktopMove, key = env.UPGRADE_TOKEN) {
    const body = JSON.stringify(input);
    return receive.request("/api/internal/assigned-computers/desktop-move", { method: "POST",
      headers: { "content-type": "application/json", "x-matrix-desktop-signature": desktopMoveSignature(key, body) }, body });
  }
  const service = new EmployeeComputerService(harness.db, null, undefined, async input => {
    dispatches++;
    expect((await deliver({ ...input, machineId: otherMachine })).status).toBe(403);
    expect((await deliver(input, "unrelated-fixture")).status).toBe(403);
    expect((await deliver(input)).status).toBe(204);
    expect((await deliver(input)).status).toBe(409);
  });
  const ref = { organizationId, rabbitId, computerId: "computer:workstation" };
  const initial = await desktop.getOrCreate(OWNER);
  const input = { ...ref, icon: initial.document.desktop.icons[0]!.path, revision: initial.revision, x: 43, y: 58 };
  await expect(service.move(OWNER, { ...input, leaseId: crypto.randomUUID() })).rejects.toMatchObject({ code: "forbidden" });
  expect(dispatches).toBe(0);
  const lease = await service.takeControl(OWNER, { ...ref, machineId });
  await service.move(OWNER, { ...input, leaseId: lease.leaseId });
  const edited = await desktop.getOrCreate(OWNER);
  expect(edited.document.desktop.icons[0]).toMatchObject({ path: input.icon, x: 43, y: 58 });
  await service.leave(OWNER, { ...ref, leaseId: lease.leaseId });
  await expect(service.move(OWNER, { ...input, revision: edited.revision, leaseId: lease.leaseId })).rejects.toMatchObject({ code: "forbidden" });
  expect(dispatches).toBe(1);
});

it("checks the org funding grant again after approval and refuses an expired quote", async () => {
  await sql`UPDATE rabbit_profiles SET home_computer_id=NULL WHERE rabbit_id=${rabbitId}`.execute(harness.db);
  const config = { NODE_ENV: "test", MATRIX_DEV_WORK_COMPUTER_PAYER_ORG: organizationId };
  let now = Date.now();
  const service = new EmployeeComputerService(harness.db, developmentWorkComputerProvider(config), () => new Date(now));
  const subject = { organizationId, rabbitId };
  const quote = await service.quote(OWNER, { ...subject, payer: "organization" });
  expect(quote.payerId).toBe(organizationId);
  config.MATRIX_DEV_WORK_COMPUTER_PAYER_ORG = "org_else";
  await expect(service.approve(OWNER, { ...subject, quoteId: quote.quoteId, approved: true })).rejects.toThrow();
  config.MATRIX_DEV_WORK_COMPUTER_PAYER_ORG = organizationId;
  now = Date.parse(quote.expiresAt);
  await expect(service.approve(OWNER, { ...subject, quoteId: quote.quoteId, approved: true })).rejects.toMatchObject({ code: "conflict" });
  const next = await service.quote(OWNER, { ...subject, payer: "organization" });
  expect((await service.approve(OWNER, { ...subject, quoteId: next.quoteId, approved: true })).provider).toBe("development");
});

it("reconciles an approved employee machine for the team as soon as the platform reports it running", async () => {
  const subject = { organizationId, rabbitId };
  const allocation = { machineId, runtimeSlot: "workstation", computerId: "computer:workstation", provider: "hosted", status: "provisioning" };
  await sql`UPDATE rabbit_profiles SET home_dedicated=true, home_computer_id=${allocation.computerId},
    computer_allocation=${JSON.stringify(allocation)}::jsonb WHERE rabbit_id=${rabbitId}`.execute(harness.db);
  const local = developmentWorkComputerProvider({ NODE_ENV: "test" })!;
  let ready = false;
  let checks = 0;
  const service = new EmployeeComputerService(harness.db, { ...local, async status(target, id) {
    checks++;
    expect([target.ownerId, target.organizationId, id]).toEqual([OWNER, organizationId, machineId]);
    return ready ? "running" : "provisioning";
  } });
  expect((await service.resolve(OWNER, subject)).status).toBe("provisioning");
  ready = true;
  expect(await service.resolve("user_member", subject)).toMatchObject({ status: "running", canTakeControl: false });
  expect((await service.resolve(OWNER, subject)).status).toBe("running");
  expect(checks).toBe(2);
});
