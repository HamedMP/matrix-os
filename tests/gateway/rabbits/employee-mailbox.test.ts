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
  expect(await (await h.request(path + "/mailbox/inbox")).json()).toMatchObject({ messages: [{ id: "employee" }] });
  const service = new EmployeeMailboxes(h.db as never, client, async () => true);
  const msg = { to: "other@example.org", subject: "Reply", body: "Hi" };
  await service.execute(OWNER, employee.id, revision, msg);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ connectionId: connection, params: { ...msg, from: selection.address } }));
  connection = "new_account_same_label";
  await expect(service.execute(OWNER, employee.id, revision, msg)).rejects.toThrow();
  expect((await h.request(path + "/mailbox", json({ baseRevision: revision, selection: null }))).status).toBe(200);
  await expect(service.execute(OWNER, employee.id, revision, msg)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});
