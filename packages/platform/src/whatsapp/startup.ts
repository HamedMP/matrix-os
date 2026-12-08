import { createAccountDeletionMutationGuard } from '../account-deletion/integration-admission.js';
import type { PlatformDB } from '../db.js';
import type { ClerkAuth } from '../clerk-auth.js';
import { isWhatsAppSenderAllowed, readWhatsAppConfig } from './config.js';
import { createWhatsAppRepository } from './repository.js';
import { createWhatsAppAgentClient } from './agent-client.js';
import type { Kysely } from 'kysely';
import { matrixChatHandoffUrl } from '@matrix-os/contracts';
import { createApprovalLinkIssuer, createApprovalLinks, type ApprovalLinkDatabase } from '../messaging-rabbit/approval-links.js';
import { createApprovalRoutes } from '../messaging-rabbit/approval-routes.js';
import { createRabbitOutbox, OUTBOX_PREVIOUS_KEYS, type DeliveryOutcome, type OutboxItem, type RabbitOutboxDatabase } from '../messaging-rabbit/outbox.js';
import { createMessagingAnalytics } from '../messaging-rabbit/analytics.js';
import { createNotifyRoutes, createRabbitNotifier } from '../messaging-rabbit/notify-routes.js';
import { TelegramSendError } from '../telegram/bot-api.js';
import { sendWhatsAppText, WhatsAppSendError } from './cloud-api.js';
import { getRunningUserMachineByHandle } from '../db.js';
import { buildPlatformVerificationToken, timingSafeTokenEquals } from '../platform-token.js';
import { hkdfSync } from 'node:crypto';
import { sql } from 'kysely';
import { createPrimaryAgentTargetResolver } from './primary-target.js';
import { createWhatsAppService } from './service.js';
import { createWhatsAppRoutes } from './routes.js';
import { Hono } from 'hono';
import { createJourneyUserResolver } from '../journey-routes.js';
import { createWhatsAppSettingsRoutes } from './settings-routes.js';
import { createMessagingHandoffRoutes } from './handoff-routes.js';
import { appOrigin } from '../origins.js';
import { createWhatsAppMatrixCodeLinks } from './matrix-code-link.js';
import { createRabbitLinkRoutes } from '../messaging-rabbit/link-routes.js';
import { createMessagingFeatureGate } from '../messaging-rabbit/feature-gate.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { createConfiguredTelegramRuntime } from '../telegram/startup.js';

/** Compose once at process startup. Request replicas enqueue; the designated
 * platform background worker drains the shared durable queue. */
export function createConfiguredWhatsAppRuntime(deps: {
  db: PlatformDB; env: NodeJS.ProcessEnv; clerkAuth?: ClerkAuth; featureFlags?: ServerFeatureFlags;
}) {
  const config = readWhatsAppConfig(deps.env);
  // Spec 2795 R-W1: the kill switch is fail-closed and evaluated for a fixed platform subject.
  const gate = createMessagingFeatureGate({ env: deps.env, flags: deps.featureFlags });
  const enabled = () => gate.isEnabled('messaging_whatsapp_rabbit', 'platform:whatsapp');
  const businessNumber = /^[1-9][0-9]{6,14}$/.test(deps.env.WHATSAPP_BUSINESS_PHONE_NUMBER ?? '') ? deps.env.WHATSAPP_BUSINESS_PHONE_NUMBER! : null;
  const resolveOwner = createJourneyUserResolver({ clerkAuth: deps.clerkAuth, syncJwtSecret: deps.env.PLATFORM_JWT_SECRET });
  const publicOrigin = appOrigin(deps.env);
  const readRoutes = (getConnection?: Parameters<typeof createWhatsAppSettingsRoutes>[0]['getConnection'],
    rabbit?: Parameters<typeof createRabbitLinkRoutes>[0]['whatsapp']) =>
    // Link writes take the shared account-deletion guard and owner lock (WhatsApp and Telegram).
    new Hono().use('/api/messaging/rabbit/*', createAccountDeletionMutationGuard({ db: deps.db, env: deps.env, resolveOwner }))
      .route('/', createMessagingHandoffRoutes()).route('/', createWhatsAppSettingsRoutes({ resolveOwner, getConnection,
      phoneNumber: deps.env.WHATSAPP_BUSINESS_PHONE_NUMBER, admissionMode: config?.admissionMode }))
      .route('/', createRabbitLinkRoutes({ resolveOwner, gate, publicOrigin, analytics, ...(rabbit ? { whatsapp: rabbit } : {}) }));
  const analytics = createMessagingAnalytics(deps.env);
  // Spec 2795 C5 (R-W7): approval links for both rabbit channels, decided on /approve/:token.
  const links = createApprovalLinks(deps.db.kysely as unknown as Kysely<ApprovalLinkDatabase>);
  const jwtSecret = deps.env.PLATFORM_JWT_SECRET ?? '';
  // The WhatsApp agent relays decisions when configured; otherwise one client is created on first use.
  let relayAgent: ReturnType<typeof createWhatsAppAgentClient> | null = null;
  const relayClient = () => relayAgent ??= jwtSecret.length >= 32
    ? createWhatsAppAgentClient(createPrimaryAgentTargetResolver({ db: deps.db, env: deps.env, secret: jwtSecret, publicUrl: publicOrigin })) : null;
  // R-W7: approval links take the owner's Clerk session only. A platform sync JWT (CLI, native token paste)
  // is not a signed-in owner in a browser and never reads or decides a link.
  const resolveClerkOwner = createJourneyUserResolver({ clerkAuth: deps.clerkAuth });
  const approvalRoutes = createApprovalRoutes({ links, resolveOwner: resolveClerkOwner, publicOrigin, analytics,
    publishableKey: deps.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? deps.env.CLERK_PUBLISHABLE_KEY, relay: async (input) => {
    const client = relayClient();
    if (!client) throw new Error('Approval relay unavailable');
    return client.decide(input.owner, input);
  } });
  // A high-risk approval without its canonical action digest gets no link (null): the channel points to Matrix.
  const approvalLink = createApprovalLinkIssuer(links, publicOrigin);
  const sweep = setInterval(() => { void links.sweep().catch((error: unknown) => console.warn('[messaging] approval link sweep failed', error instanceof Error ? error.name : 'UnknownError')); }, 60_000);
  sweep.unref();
  // Spec 2795 C2: the rabbit channels share this runtime, so platform startup keeps one mount.
  const telegram = createConfiguredTelegramRuntime({ db: deps.db, env: deps.env, gate, publicOrigin, resolveOwner, approvalLink: approvalLink('telegram'), analytics });
  // Spec 2795 C4 (R-W6): pings the rabbit sends first, WhatsApp inside its 24 h window, else Telegram.
  const outboxKey = payloadKeyFor(deps.env, jwtSecret);
  const outbox = outboxKey ? createRabbitOutbox(deps.db.kysely as unknown as Kysely<RabbitOutboxDatabase>, outboxKey) : null;
  let whatsappPing: ((owner: string, text: string) => Promise<boolean>) | null = null;
  const notifier = outbox && createRabbitNotifier({ outbox, deliver: async (item) => {
    const outcome = await deliverPing(item);
    if (outcome.status === 'sent') analytics.capture(item.owner, { event: 'messaging_notify_sent', channel: outcome.channel, kind: item.kind, template: false });
    else if (outcome.status !== 'unknown') analytics.capture(item.owner, { event: 'messaging_notify_dropped', reason: outcome.status });
    return outcome;
  } });
  async function deliverPing(item: OutboxItem): Promise<DeliveryOutcome> {
    const text = item.kind === 'needs_you' && item.chatId ? `${item.text}\n${matrixChatHandoffUrl(publicOrigin, item.chatId)}` : item.text;
    try { if (whatsappPing && await whatsappPing(item.owner, text)) return { status: 'sent', channel: 'whatsapp' }; }
    catch (error: unknown) {
      // An ambiguous send may have been delivered: it counts as sent-unknown, never as a drop or a Telegram retry.
      if (error instanceof WhatsAppSendError && error.ambiguous) return { status: 'unknown', channel: 'whatsapp' };
      console.warn('[messaging] WhatsApp ping refused', error instanceof Error ? error.name : 'UnknownError');
    }
    try { return await telegram.sendToOwner(item.owner, text) ? { status: 'sent', channel: 'telegram' } : { status: 'no_channel' }; }
    catch (error: unknown) { return error instanceof TelegramSendError && !error.ambiguous ? { status: 'failed' } : { status: 'unknown', channel: 'telegram' }; }
  }
  const notifyRoutes = !outbox ? misconfiguredNotifyRoutes() : createNotifyRoutes({ outbox, gate, publicOrigin, resolveOwner, authenticateMachine: async (c) => {
    const handle = c.req.header('x-matrix-handle');
    const platformSecret = deps.env.PLATFORM_SECRET ?? '';
    if (!handle || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(handle) || platformSecret.length < 32) return null;
    const machine = await getRunningUserMachineByHandle(deps.db, handle);
    const bearer = c.req.header('authorization')?.replace(/^Bearer /, '');
    return machine && timingSafeTokenEquals(bearer, buildPlatformVerificationToken(machine.handle, platformSecret)) ? { ownerId: machine.clerkUserId } : null;
  } });
  const withTelegram = <T extends { routes: Hono; start: () => void; shutdown: () => Promise<void> }>(runtime: T) => ({
    routes: runtime.routes.route('/', telegram.routes).route('/', approvalRoutes).route('/', notifyRoutes),
    start: () => { runtime.start(); telegram.start(); notifier?.start(); },
    shutdown: async () => { clearInterval(sweep); await Promise.all([runtime.shutdown(), telegram.shutdown(), notifier?.shutdown()]); await analytics.shutdown(); },
  });
  if (!config) return withTelegram({ routes: readRoutes(), start: () => undefined, shutdown: async () => undefined });
  const secret = deps.env.PLATFORM_JWT_SECRET ?? '';
  const publishableKey = deps.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? deps.env.CLERK_PUBLISHABLE_KEY ?? '';
  if (!deps.clerkAuth || secret.length < 32 || !publishableKey) throw new Error('WhatsApp authentication is unavailable');
  const clerkAuth = deps.clerkAuth;
  const repository = createWhatsAppRepository(deps.db, config.encryptionKey);
  const agent = createWhatsAppAgentClient(createPrimaryAgentTargetResolver({ db: deps.db, env: deps.env, secret, publicUrl: config.publicUrl }));
  relayAgent = agent;
  whatsappPing = async (owner, text) => {
    if (!await enabled()) return false;
    const connection = await repository.getConnection(owner);
    if (!connection || !await whatsappWindowOpen(deps.db, connection.sender)) return false;
    // Inside the window a free-form message is allowed; outside it needs an approved template (not yet available).
    // A linked account may receive messages under the same policy as normal replies, even in allowlist mode.
    await sendWhatsAppText({ ...config, allowedSenders: [...config.allowedSenders, connection.sender] }, connection.sender, text);
    return true;
  };
  // Codes follow the webhook's enrollment policy, so a number the allowlist would drop never gets one.
  const codes = createWhatsAppMatrixCodeLinks(deps.db, config.encryptionKey, Date.now, (phone) => isWhatsAppSenderAllowed(config, phone));
  // "Ask before acting" (default on) keeps WhatsApp turns supervised; full access only when the owner turned it off.
  const allowFullAccess = async (owner: string): Promise<boolean> => {
    try {
      const row = await sql<{ ask: boolean }>`SELECT ask_before_acting AS ask FROM messaging_rabbit_preferences WHERE owner = ${owner}`.execute(deps.db.kysely);
      return row.rows[0]?.ask === false;
    } catch (error: unknown) {
      console.warn('[messaging] preferences unavailable; asking before acting', error instanceof Error ? error.name : 'UnknownError');
      return false;
    }
  };
  const service = createWhatsAppService({ config, repository, agent, enabled, codes, analytics, allowFullAccess, approvalLink: approvalLink('whatsapp') });
  const routes = createWhatsAppRoutes({ config, repository, service, publishableKey,
    admissionMiddleware: createAccountDeletionMutationGuard({ db: deps.db, env: deps.env,
      resolveOwner: (c) => c.get('whatsappOwner') as string | undefined }),
    authenticate: async (bearer) => {
      const verified = await clerkAuth.verify(bearer);
      return verified.authenticated && verified.userId ? verified.userId : null;
    },
  });
  return withTelegram({ routes: readRoutes(repository.getConnection, { codes, getConnection: repository.getConnection, disconnect: repository.disconnect, businessNumber })
    .route('/', routes), start: service.start, shutdown: service.shutdown });
}

/**
 * Outbox payload keys: MESSAGING_PAYLOAD_KEY (base64, 32 bytes) when set, else derived from the platform JWT
 * secret. Rows live 24 h, so a rotation keeps the replaced keys readable: MESSAGING_PAYLOAD_KEY_PREVIOUS
 * (comma-separated base64 keys) and the derived key that an explicit key takes over from.
 */
export function payloadKeyFor(env: NodeJS.ProcessEnv, secret: string): { current: Buffer; previous: Buffer[] } | null {
  const decode = (value: string | undefined) => { const key = value ? Buffer.from(value.trim(), 'base64') : null; return key?.length === 32 ? key : null; };
  const explicit = decode(env.MESSAGING_PAYLOAD_KEY);
  const derived = secret.length >= 32 ? Buffer.from(hkdfSync('sha256', Buffer.from(secret), Buffer.alloc(0), 'matrix-rabbit-outbox-v1', 32)) : null;
  const current = explicit ?? derived;
  if (!current) return null;
  const listed = (env.MESSAGING_PAYLOAD_KEY_PREVIOUS ?? '').split(',').slice(0, OUTBOX_PREVIOUS_KEYS).flatMap((value) => decode(value) ?? []);
  return { current, previous: [...listed, ...(derived ? [derived] : [])].filter((key) => !key.equals(current)).slice(0, OUTBOX_PREVIOUS_KEYS) };
}

/** R-W6: WhatsApp allows free-form messages for 24 h after the user's last message; treated as closed at 23 h 50 min. */
export async function whatsappWindowOpen(db: PlatformDB, sender: string, now: number = Date.now()): Promise<boolean> {
  // Inbound job ids are Meta message ids; internal jobs (verification:, connected:, stop) carry a colon.
  // expires_at is the provider message time + 24 h (capped at receipt + 24 h), so a delayed webhook never extends the window.
  const row = await sql<{ closes: number | string | null }>`SELECT max(expires_at) AS closes FROM whatsapp_jobs WHERE sender = ${sender} AND position(':' in id) = 0`.execute(db.kysely);
  const closes = row.rows[0]?.closes;
  return closes !== null && closes !== undefined && now < Number(closes) - 10 * 60_000;
}

/** Without a payload key the outbox stays off; the routes say so instead of looking missing. */
function misconfiguredNotifyRoutes(): Hono {
  const app = new Hono();
  for (const path of ['/internal/messaging/notify', '/api/messaging/rabbit/preferences']) app.all(path, (c) => c.json({ error: 'misconfigured' }, 503));
  return app;
}
