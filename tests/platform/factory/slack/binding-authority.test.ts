import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLATFORM_FACTORY_PATHS } from "@matrix-os/contracts/factory";
import { encryptSlackToken } from "../../../../packages/platform/src/slack/security.js";
import { withFactorySlackIngress } from "../../../../packages/platform/src/factory/slack/index.js";
import {
  BOT, FACTORY_CHANNEL, MEMBER, NIMA_SLACK, ORG, OWNER, TEAM, config, createFactorySlackFixture, envelope, signedRequest, type FactorySlackFixture,
} from "./helpers.js";

let fx: FactorySlackFixture;
let app: Hono;
let passedThrough = 0;

beforeEach(async () => {
  fx = await createFactorySlackFixture();
  passedThrough = 0;
  const companyRoutes = new Hono();
  companyRoutes.post("/webhooks/slack/events", (c) => { passedThrough += 1; return c.json({ received: true }); });
  app = withFactorySlackIngress(companyRoutes, fx.factorySlack);
  await fx.linkSlackUser(NIMA_SLACK, "user_nima");
  await fx.bindFactoryChannel();
});
afterEach(async () => { await fx.destroy(); });

const mention = (extra: Record<string, unknown> = {}) => ({
  type: "app_mention", user: NIMA_SLACK, channel: FACTORY_CHANNEL, text: `<@${BOT}> fix the login toggle`, ts: "1712345678.000100", ...extra,
});
const sendEvent = (event: Record<string, unknown>, eventId = "Ev0001") => app.request("/webhooks/slack/events", signedRequest(envelope(event, eventId)));
const publish = (clientMessageId: string) => fx.factorySlack.routes.request(PLATFORM_FACTORY_PATHS.slackPost, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ clientMessageId, channel: FACTORY_CHANNEL, text: "Run started" }),
});

async function reinstall() {
  await fx.slackRepository.revokeInstallation(config.appId, TEAM);
  await fx.slackRepository.saveInstallation({
    appId: config.appId, teamId: TEAM, organizationId: ORG, installedBy: OWNER, botUserId: BOT,
    encryptedBotToken: encryptSlackToken("xoxb-new", config.tokenEncryptionKey, `${config.appId}:${TEAM}`),
  });
}

describe("factory channel bindings and the Slack installation", () => {
  it("does not restore a binding's inbound or outbound authority after the app is revoked and reinstalled", async () => {
    await reinstall();

    expect((await sendEvent(mention())).status).toBe(200);
    expect(fx.forwardToOwner).not.toHaveBeenCalled();
    expect(passedThrough).toBe(1);
    expect((await publish("msg.after-reinstall")).status).toBe(403);
    expect(fx.api.postMessage).not.toHaveBeenCalled();

    const list = await fx.factorySlack.routes.request(`/api/organizations/${ORG}/slack/factory-channels`);
    expect(await list.json()).toEqual({ channels: [{ channel: FACTORY_CHANNEL, factoryId: "matrix-os", enabled: false }] });
  });

  it("gives a binding its authority back once an admin approves it again under the new installation", async () => {
    await reinstall();
    await fx.factorySlack.repository.saveChannel({
      appId: config.appId, teamId: TEAM, channelId: FACTORY_CHANNEL, organizationId: ORG, ownerId: OWNER,
      factoryId: "matrix-os", enabled: true, configuredBy: OWNER,
    }, { expectedInstallationGeneration: 3 });

    expect((await sendEvent(mention())).status).toBe(200);
    expect(fx.forwardToOwner).toHaveBeenCalledTimes(1);
    expect((await publish("msg.re-approved")).status).toBe(200);
  });

  it("refuses to forward when the owner leaves while Slack thread context is being fetched", async () => {
    fx.api.replies.mockImplementation(async () => {
      fx.state.ownerMember = false;
      return { messages: [{ user: "U0OTHER001", text: "earlier", ts: "1712345600.000100" }], hasMore: false };
    });

    const response = await sendEvent(mention({ ts: "1712345678.000200", thread_ts: "1712345600.000100" }));

    expect(response.status).toBe(503);
    expect(fx.forwardToOwner).not.toHaveBeenCalled();
  });

  it("refuses to forward when an admin disables the channel while Slack thread context is being fetched", async () => {
    fx.api.replies.mockImplementation(async () => {
      await fx.bindFactoryChannel(FACTORY_CHANNEL, false);
      return { messages: [], hasMore: false };
    });

    const response = await sendEvent(mention({ ts: "1712345678.000200", thread_ts: "1712345600.000100" }));

    expect(response.status).toBe(503);
    expect(fx.forwardToOwner).not.toHaveBeenCalled();
  });

  it("refuses to forward a sender's member rights when they disconnect Slack while thread context is being fetched", async () => {
    fx.api.replies.mockImplementation(async () => {
      await fx.slackRepository.removeLink(config.appId, TEAM, MEMBER);
      return { messages: [], hasMore: false };
    });

    const response = await sendEvent(mention({ ts: "1712345678.000200", thread_ts: "1712345600.000100" }));

    expect(response.status).toBe(503);
    expect(fx.forwardToOwner).not.toHaveBeenCalled();
  });

  it("refuses to forward a sender's member rights when they leave the organization while thread context is being fetched", async () => {
    fx.api.replies.mockImplementation(async () => {
      fx.state.member = false;
      return { messages: [], hasMore: false };
    });

    const response = await sendEvent(mention({ ts: "1712345678.000200", thread_ts: "1712345600.000100" }));

    expect(response.status).toBe(503);
    expect(fx.forwardToOwner).not.toHaveBeenCalled();
  });

  it("forwards the sender's member identity when nothing changed while thread context was fetched", async () => {
    const response = await sendEvent(mention({ ts: "1712345678.000200", thread_ts: "1712345600.000100" }));

    expect(response.status).toBe(200);
    expect(fx.forwardToOwner).toHaveBeenCalledTimes(1);
    expect(fx.forwardToOwner.mock.calls[0]![0].message.payload.actorId).toBe(MEMBER);
  });
});
