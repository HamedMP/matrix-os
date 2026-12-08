import { hkdfSync } from 'node:crypto';
import { Hono, type Context } from 'hono';
import type { PlatformDB } from '../db.js';
import { createWhatsAppAgentClient } from '../whatsapp/agent-client.js';
import { createPrimaryAgentTargetResolver } from '../whatsapp/primary-target.js';
import { createTelegramBotApi } from './bot-api.js';
import { readTelegramConfig } from './config.js';
import { createTelegramRepository } from './repository.js';
import { createTelegramService } from './service.js';
import { createTelegramLinkRoutes } from '../messaging-rabbit/telegram-link-routes.js';
import type { MessagingFeatureGate } from '../messaging-rabbit/feature-gate.js';

/** Payload key: `MESSAGING_PAYLOAD_KEY` (base64, 32 bytes) when set, else derived from the platform JWT secret. */
function payloadKey(env: NodeJS.ProcessEnv, secret: string): Buffer {
  const explicit = env.MESSAGING_PAYLOAD_KEY ? Buffer.from(env.MESSAGING_PAYLOAD_KEY, 'base64') : null;
  if (explicit?.length === 32) return explicit;
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret), Buffer.alloc(0), 'matrix-telegram-payload-v1', 32));
}

/** Spec 2795 C2. Unconfigured: the owner routes answer 503 `misconfigured`; no webhook, no worker. */
export function createConfiguredTelegramRuntime(deps: {
  db: PlatformDB; env: NodeJS.ProcessEnv; gate: MessagingFeatureGate; publicOrigin: string; resolveOwner(c: Context): Promise<string | null>;
  approvalLink?: Parameters<typeof createTelegramService>[0]['approvalLink'];
  analytics?: import('../messaging-rabbit/analytics.js').MessagingAnalytics;
  isDeletionPending?(owner: string): Promise<boolean>;
}) {
  const config = readTelegramConfig(deps.env);
  const secret = deps.env.PLATFORM_JWT_SECRET ?? '';
  if (!config || secret.length < 32) {
    return { routes: new Hono().route('/', createTelegramLinkRoutes({ resolveOwner: deps.resolveOwner, gate: deps.gate, publicOrigin: deps.publicOrigin })),
      start: () => undefined, shutdown: async () => undefined, eraseOwner: async () => undefined, sendToOwner: async () => false };
  }
  const repository = createTelegramRepository(deps.db, payloadKey(deps.env, secret));
  const agent = createWhatsAppAgentClient(createPrimaryAgentTargetResolver({ db: deps.db, env: deps.env, secret, publicUrl: deps.publicOrigin }), fetch, 'telegram');
  const service = createTelegramService({ config, repository, agent, api: createTelegramBotApi(config.botToken), publicUrl: deps.publicOrigin,
    enabled: () => deps.gate.isEnabled('messaging_telegram_rabbit', 'platform:telegram'), ...(deps.approvalLink ? { approvalLink: deps.approvalLink } : {}) });
  const routes = new Hono().route('/', service.webhook())
    .route('/', createTelegramLinkRoutes({ resolveOwner: deps.resolveOwner, gate: deps.gate, publicOrigin: deps.publicOrigin,
      telegram: { repository, botUsername: config.botUsername }, ...(deps.analytics ? { analytics: deps.analytics } : {}),
      ...(deps.isDeletionPending ? { isDeletionPending: deps.isDeletionPending } : {}) }));
  const api = createTelegramBotApi(config.botToken);
  /** C4: a ping to the owner's linked Telegram account; false when none is linked. Throws TelegramSendError. */
  const sendToOwner = async (owner: string, text: string): Promise<boolean> => {
    // The kill switch (and its parents) fail closed for pings too.
    if (!await deps.gate.isEnabled('messaging_telegram_rabbit', 'platform:telegram')) return false;
    const connection = await repository.getConnection(owner);
    if (!connection) return false;
    await api.sendMessage(connection.telegramUserId, text);
    return true;
  };
  return { routes, start: service.start, shutdown: service.shutdown, eraseOwner: repository.eraseOwner, sendToOwner };
}
