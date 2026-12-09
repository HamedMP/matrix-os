import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "kysely";
import { createAppCapabilityRoutes } from "../../../packages/gateway/src/app-capabilities/routes.js";
import { createAppCapabilityClient } from "@matrix-os/contracts";
import { createOrganizationPrecondition } from "../../../packages/gateway/src/collaboration/organization-precondition.js";
import { afterEach, expect, it, vi } from "vitest";
import { createBotIntegrationClient } from "../../../packages/gateway/src/bots/integration-client.js";
import { EmployeeMailboxes } from "../../../packages/gateway/src/rabbits/mailboxes.js";
import { createRabbitHarness, OWNER, OTHER } from "./support.js";

let h: Awaited<ReturnType<typeof createRabbitHarness>> | undefined;
afterEach(async () => { await h?.close(); });
it("binds a verified alias on the exact connection, filters other recipients and revokes before dispatch", async () => {
  let connection = "acct_original";
  const send = vi.fn();
  const client = createBotIntegrationClient(async (_owner, req) => {
    if (!req.body) return Response.json([{ id: connection, service: "microsoft_outlook", account_label: "Support", status: "active" }]);
    expect(req.body.connectionId).toBe(connection);
    if (req.body.action === "mailbox_identities") return Response.json({ data: { mail: "owner@example.org", proxyAddresses: ["smtp:employee@example.org"] } });
    if (req.body.action === "employee_inbox") return Response.json({ data: { value: ["employee", "owner"].map(id => ({
      id, subject: id, bodyPreview: id, toRecipients: [{ emailAddress: { address: id + "@example.org" } }], ccRecipients: [],
    })) } });
    if (req.body.action === "employee_sent") return Response.json({ data: { value: ["employee", "owner"].map(id => ({
      id: id + "-sent", subject: "Reply", from: { emailAddress: { address: id + "@example.org" } }, bodyPreview: id, toRecipients: [], ccRecipients: [],
    })) } });
    await req.beforeSend?.(req.signal);
    send(req.body);
    return Response.json({ data: {} });
  });
  h = await createRabbitHarness({ mailClient: client });
  const employee = await h.createAgent(OWNER, "Support", 1);
  const path = "/api/rabbits/" + employee.id;
  const { profile } = await (await h.request(path + "/profile")).json();
  const json = (body: unknown, method = "POST") => ({ method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  expect((await h.request(path, json({ baseRevision: profile.revision, role: "Support", workIdentity: { slack: "@support" } }, "PATCH"))).status).toBe(200);
  expect((await h.request(path + "/mailbox/accounts", { scopes: "rabbits.read" })).status).toBe(403);
  expect((await h.request(path + "/mailbox", { user: OTHER })).status).toBe(404);
  const { accounts } = await (await h.request(path + "/mailbox/accounts")).json();
  const { revision: baseRevision } = await (await h.request(path + "/mailbox")).json();
  const selection = { key: accounts[0].key, service: "microsoft_outlook", address: "employee@example.org", send: true };
  expect((await h.request(path + "/mailbox", json({ baseRevision, selection: { ...selection, address: "fake@example.org" } }))).status).toBe(403);
  const response = await h.request(path + "/mailbox", json({ baseRevision, selection }));
  expect(response.status).toBe(200);
  const { revision } = await response.json();
  expect((await h.request(path + "/mailbox", json({ baseRevision, selection: null }))).status).toBe(409);
  expect(await (await h.request(path + "/mailbox/inbox")).json()).toMatchObject({ messages: [{ id: "employee" }, { id: "employee-sent", sent: true }] });
  const service = new EmployeeMailboxes(h.db as never, client, async () => true);
  await mkdir(join(h.home, "apps/mail"), { recursive: true });
  await writeFile(join(h.home, "apps/mail/matrix.json"), JSON.stringify({name:"Mail",slug:"mail",version:"1.0.0",runtime:"static",runtimeVersion:"^1.0.0",scope:"personal",listingTrust:"first_party"}));
  const routes = createAppCapabilityRoutes({ homePath: h.home, ownerIds: [OWNER], resolveOwner: () => OWNER, integrations: client, employeeMail: () => service, aiAllowed: async () => false });
  const invoke = (app: string, input: unknown) => routes.request("/", { method: "POST", body: JSON.stringify({ app, input }) });
  const bridge = createAppCapabilityClient(async input => (await invoke("mail", input)).json());
  const [box] = await bridge.employeeMailboxes();
  expect(box).toMatchObject({ rabbitId: employee.id, revision, address: selection.address });
  expect(await bridge.employeeInbox(box!.rabbitId, box!.revision)).toHaveLength(2);
  expect((await invoke("calendar", { kind: "employeeMail.list" })).status).toBe(403);
  const msg = { to: "other@example.org", subject: "Reply", body: "Hi" };
  await service.execute(OWNER, employee.id, revision, msg);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ connectionId: connection, params: { ...msg, from: selection.address } }));
  connection = "new_account_same_label";
  await expect(service.execute(OWNER, employee.id, revision, msg)).rejects.toThrow();
  expect((await h.request(path + "/mailbox", json({ baseRevision: revision, selection: null }))).status).toBe(200);
  await expect(service.execute(OWNER, employee.id, revision, msg)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  expect(await bridge.employeeMailboxes()).toEqual([]);
  expect((await invoke("mail", { kind: "employeeMail.inbox", rabbitId: employee.id, revision })).status).toBe(403);

  // Moving the record changes the authorization scope and invalidates outstanding grants.
  connection = "acct_original";
  const personal = await service.current(OWNER, employee.id, null);
  const bound = await service.update(OWNER, employee.id, personal!.revision, selection);
  await sql`UPDATE rabbit_profiles SET scope='org', organization_id='org_support' WHERE rabbit_id=${employee.id}`.execute(h.db);
  let member = true;
  const scoped = new EmployeeMailboxes(h.db as never, client, async () => true, createOrganizationPrecondition({ source: {
    assertMembership: async () => member ? { member: true, expiresAt: new Date(Date.now() + 60_000).toISOString(), membershipEpoch: "1", aiSubmission: "owner_only" } : { member: false },
  } }));
  expect(await scoped.current(OWNER, employee.id, null)).toBeNull();
  const transferred = await scoped.current(OWNER, employee.id, "org_support");
  expect(transferred).toMatchObject({ binding: null, revision: bound.revision + 1 });
  await scoped.update(OWNER, employee.id, transferred!.revision, selection);
  member = false;
  expect(await scoped.list(OWNER)).toEqual([]);
  await expect(scoped.execute(OWNER, employee.id, transferred!.revision + 1, msg)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});
