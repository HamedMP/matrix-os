import { Hono } from "hono";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import type { PlatformDb } from "../../packages/gateway/src/platform-db.js";
import { createBotIntegrationClient } from "../../packages/gateway/src/bots/integration-client.js";
import { mailAccounts, mailIdentities, readEmployeeInbox } from "../../packages/gateway/src/rabbits/mailbox-provider.js";
import { describe, expect, it, vi } from "vitest";
import { getAction } from "../../packages/gateway/src/integrations/registry.js";
import { gmailApiTarget } from "../../packages/gateway/src/integrations/native-gmail/request.js";

const from = "assistant@example.org";
const message = { from, to: "colleague@example.net", subject: "Re: schedule", body: "Thursday works." };

describe("delegated employee sender", () => {
  it("delivers only verified Gmail-alias mail through the registered integration routes", async () => {
    const row = { id: "c1", user_id: "owner", service: "gmail", account_label: "Support", status: "active", pipedream_account_id: "apn_fixture" };
    const db = { listConnectedServices: async () => [row], getUserById: async () => ({ pipedream_external_id: "pd_fixture" }), touchServiceUsage: vi.fn() };
    const proxyGet = vi.fn(async (request: { url: string; accountId: string; params?: Record<string, string> }) => {
      expect(request.accountId).toBe(row.pipedream_account_id);
      const url = new URL(request.url);
      if (url.pathname.endsWith("/sendAs")) return { sendAs: [
        { sendAsEmail: "owner@example.org", isPrimary: true }, { sendAsEmail: from, verificationStatus: "accepted" },
        { sendAsEmail: "pending@example.org", verificationStatus: "pending" },
      ] };
      if (url.pathname.endsWith("/messages")) {
        expect(request.params?.q).toContain("to:" + from);
        return { messages: [{ id: "mine" }, { id: "sibling" }, { id: "outgoing" }, { id: "wrong_sender" }] };
      }
      const id = url.pathname.split("/").pop();
      return { id, labelIds: id === "outgoing" || id === "wrong_sender" ? ["SENT"] : ["INBOX"], payload: { mimeType: "text/plain", headers: [
        { name: "From", value: id === "outgoing" || id === "sibling" ? from : "owner@example.org" },
        { name: "To", value: id === "mine" ? "Assistant <" + from + ">" : "owner@example.org" }, { name: "Subject", value: id },
      ], body: { data: Buffer.from("The message").toString("base64url") } } };
    });
    const app = new Hono();
    app.get("/", c => c.json([row]));
    app.route("/", createIntegrationRoutes({ db: db as unknown as PlatformDb, webhookSecret: "fixture",
      resolveUserId: async () => "owner", pipedream: { proxyGet, getAppInfo: async () => null } as unknown as PipedreamConnectClient }));
    const client = createBotIntegrationClient((_owner, req) => Promise.resolve(app.request(req.path, {
      method: req.method, headers: { "content-type": "application/json" }, body: JSON.stringify(req.body), signal: req.signal,
    })));
    const [account] = await mailAccounts(client, "owner");
    expect(await mailIdentities(client, "owner", account!)).toEqual({ primary: "owner@example.org", addresses: ["owner@example.org", from] });
    expect(await readEmployeeInbox(client, "owner", account!, from)).toEqual([{ id: "mine", from: "owner@example.org", subject: "mine", text: "The message" }, { id: "outgoing", from, sent: true, subject: "outgoing", text: "The message" }]);
    expect(proxyGet).toHaveBeenCalledTimes(6);
  });

  it("uses the chosen From on the Gmail wire and rejects injected headers", () => {
    const action = getAction("gmail", "send_employee_mail");
    expect(action).toBeDefined();
    const raw = action!.directApi!.mapBody!(message) as { raw: string };
    expect(Buffer.from(raw.raw, "base64url").toString()).toContain(`From: ${from}\r\n`);
    expect(action!.paramsSchema!.safeParse({ ...message, from: from + "\r\nCc: other@example.net" }).success).toBe(false);
  });

  it("saves the Graph send to Sent Items with the chosen sender", () => {
    const action = getAction("microsoft_outlook", "send_employee_mail");
    expect(action?.directApi?.mapBody?.(message)).toMatchObject({
      saveToSentItems: true, message: { from: { emailAddress: { address: from } }, body: { content: message.body } },
    });
  });

  it("can look up Gmail send-as identities over the same validated transport", () => {
    const url = "https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs?fields=sendAs(sendAsEmail,isPrimary,verificationStatus)";
    expect(gmailApiTarget({ externalUserId: "user_test", url }, "GET").pathname).toMatch(/settings\/sendAs$/);
    expect(() => gmailApiTarget({ externalUserId: "user_test", url: url.split("?")[0]! }, "GET")).toThrow();
  });
});
