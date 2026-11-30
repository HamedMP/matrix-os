import { createHmac } from "node:crypto";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { vi } from "vitest";
import { bootstrapSlackDatabase, type SlackDatabase } from "../../../../packages/platform/src/slack/database.js";
import { SlackRepository } from "../../../../packages/platform/src/slack/repository.js";
import { encryptSlackToken } from "../../../../packages/platform/src/slack/security.js";
import type { FactorySlackDatabase } from "../../../../packages/platform/src/factory/slack/database.js";
import { registerPlatformFactorySlack, type PlatformFactorySlack } from "../../../../packages/platform/src/factory/slack/index.js";

export const clock = new Date("2026-11-20T10:00:00Z");
export const config = {
  appId: "A0MATRIX01", clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32),
  tokenEncryptionKey: Buffer.alloc(32, 7).toString("base64"), publicBaseUrl: "https://app.matrix-os.com",
};
export const ORG = "org_finna";
export const AVATAR_ORIGIN = "https://api.matrix-os.com";
export const TEAM = "T0FINNA001";
export const BOT = "U0BOT00001";
export const FACTORY_CHANNEL = "C0FACTORY1";
export const COMPANY_CHANNEL = "C0COMPANY1";
export const OWNER = "user_owner";
export const MEMBER = "user_nima";
export const NIMA_SLACK = "U0NIMA0001";

export function signedRequest(payload: unknown, timestamp = String(clock.getTime() / 1000)) {
  const body = JSON.stringify(payload);
  return {
    method: "POST", body,
    headers: {
      "content-type": "application/json", "x-slack-request-timestamp": timestamp,
      "x-slack-signature": `v0=${createHmac("sha256", config.signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}`,
    },
  };
}

export function envelope(event: Record<string, unknown>, eventId = "Ev0001") {
  return { type: "event_callback", api_app_id: config.appId, team_id: TEAM, event_id: eventId, event };
}

export function fakeApi() {
  return {
    exchangeCode: vi.fn(), postMessage: vi.fn(async () => ({ ts: "1712345699.000100" })),
    replies: vi.fn(async () => ({ messages: [], hasMore: false })), history: vi.fn(),
    conversationInfo: vi.fn(async () => ({ isExternalShared: false, canAccess: true })), addReaction: vi.fn(async () => undefined),
  };
}

export interface FactorySlackFixture {
  db: Kysely<FactorySlackDatabase>;
  slackRepository: SlackRepository;
  factorySlack: PlatformFactorySlack;
  api: ReturnType<typeof fakeApi>;
  forwardToOwner: ReturnType<typeof vi.fn>;
  state: { actor: string | null; admin: boolean; member: boolean; ownerMember: boolean; mainComputer: string | null };
  linkSlackUser(slackUserId: string, actorId: string): Promise<void>;
  bindFactoryChannel(channel?: string, enabled?: boolean): Promise<void>;
  destroy(): Promise<void>;
}

export async function createFactorySlackFixture(): Promise<FactorySlackFixture> {
  const instance = await KyselyPGlite.create();
  const db = new Kysely<FactorySlackDatabase>({ dialect: instance.dialect });
  await bootstrapSlackDatabase(db as unknown as Kysely<SlackDatabase>);
  const slackRepository = new SlackRepository(db as unknown as Kysely<SlackDatabase>, { now: () => clock });
  await slackRepository.saveInstallation({
    appId: config.appId, teamId: TEAM, organizationId: ORG, installedBy: OWNER, botUserId: BOT,
    encryptedBotToken: encryptSlackToken("xoxb-secret", config.tokenEncryptionKey, `${config.appId}:${TEAM}`),
  });
  const api = fakeApi();
  const state = { actor: OWNER as string | null, admin: true, member: true, ownerMember: true, mainComputer: OWNER as string | null };
  const forwardToOwner = vi.fn(async () => ({ status: 200 }));
  const factorySlack = await registerPlatformFactorySlack({
    db, config, slackRepository, api, startCleanup: false, avatarOrigin: AVATAR_ORIGIN, now: () => clock, log: () => undefined,
    resolveActor: async () => state.actor,
    requireOrgAdmin: async () => state.admin,
    // The channel owner's membership is tracked apart from the Slack sender's.
    isCurrentMember: async ({ actorId }) => (actorId === OWNER ? state.ownerMember : state.member),
    authorizeFactoryChannel: async ({ actorId }) => ({ ownerId: actorId }),
    authenticateMainComputer: async () => (state.mainComputer ? { ownerId: state.mainComputer } : null),
    forwardToOwner,
  });
  return {
    db, slackRepository, factorySlack, api, forwardToOwner, state,
    async linkSlackUser(slackUserId, actorId) {
      const hash = createHmac("sha256", "k").update(slackUserId).digest("hex");
      await slackRepository.createChallenge({ hash, appId: config.appId, teamId: TEAM, slackUserId });
      await slackRepository.completeLink({ hash, actorId, organizationId: ORG });
    },
    async bindFactoryChannel(channel = FACTORY_CHANNEL, enabled = true) {
      await factorySlack.repository.saveChannel({
        appId: config.appId, teamId: TEAM, channelId: channel, organizationId: ORG, ownerId: OWNER,
        factoryId: "matrix-os", enabled, configuredBy: OWNER,
      }, { expectedInstallationGeneration: 1 });
    },
    async destroy() { await factorySlack.close(); await db.destroy(); },
  };
}
