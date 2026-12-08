import { createAccountDeletionMutationGuard } from '../account-deletion/integration-admission.js';
import type { PlatformDB } from '../db.js';
import { getRunningUserMachineByClerkId } from '../db.js';
import type { ClerkAuth } from '../clerk-auth.js';
import { issueSyncJwt } from '../sync-jwt.js';
import { getRuntimeEntitlementDecisionForUser } from '../runtime-entitlement.js';
import { readWhatsAppConfig } from './config.js';
import { createWhatsAppRepository } from './repository.js';
import { createWhatsAppAgentClient } from './agent-client.js';
import { createWhatsAppService } from './service.js';
import { createWhatsAppRoutes } from './routes.js';
import { Hono } from 'hono';
import { createJourneyUserResolver } from '../journey-routes.js';
import { createWhatsAppSettingsRoutes } from './settings-routes.js';
import { createMessagingHandoffRoutes } from './handoff-routes.js';
import { appOrigin } from '../origins.js';
import { getAccountDeletionAdmission } from '../account-deletion/admission.js';
import { createWhatsAppMatrixCodeLinks } from './matrix-code-link.js';
import { createRabbitLinkRoutes } from '../messaging-rabbit/link-routes.js';
import { createMessagingFeatureGate } from '../messaging-rabbit/feature-gate.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';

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
  // Link writes are refused while the owner's account deletion blocks new work.
  const isDeletionPending = async (owner: string) => deps.env.ACCOUNT_DELETION_SECRET !== undefined
    && (await getAccountDeletionAdmission(deps.db, owner, deps.env)).runtimeAccess === 'blocked';
  const readRoutes = (getConnection?: Parameters<typeof createWhatsAppSettingsRoutes>[0]['getConnection'],
    rabbit?: Parameters<typeof createRabbitLinkRoutes>[0]['whatsapp']) =>
    new Hono().route('/', createMessagingHandoffRoutes()).route('/', createWhatsAppSettingsRoutes({ resolveOwner, getConnection,
      phoneNumber: deps.env.WHATSAPP_BUSINESS_PHONE_NUMBER, admissionMode: config?.admissionMode }))
      .route('/', createRabbitLinkRoutes({ resolveOwner, gate, publicOrigin, isDeletionPending, ...(rabbit ? { whatsapp: rabbit } : {}) }));
  if (!config) return { routes: readRoutes(), start: () => {}, shutdown: async () => {} };
  const secret = deps.env.PLATFORM_JWT_SECRET ?? '';
  const publishableKey = deps.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? deps.env.CLERK_PUBLISHABLE_KEY ?? '';
  if (!deps.clerkAuth || secret.length < 32 || !publishableKey) throw new Error('WhatsApp authentication is unavailable');
  const clerkAuth = deps.clerkAuth;
  const repository = createWhatsAppRepository(deps.db, config.encryptionKey);
  const agent = createWhatsAppAgentClient(async (owner) => {
    const machine = await getRunningUserMachineByClerkId(deps.db, owner, 'primary');
    if (!machine || machine.clerkUserId !== owner || machine.provisioningClass !== 'customer') return null;
    const entitlement = await getRuntimeEntitlementDecisionForUser(deps.db, owner, deps.env, machine.runtimeSlot, machine.provisioningClass);
    if (!entitlement.runtimeProxyAllowed) return null;
    // The public platform proxy resolves the fresh owner+primary-slot JWT using
    // authoritative machine data. Avoid user-controlled URLs and private-IP TLS bypass.
    const jwt = await issueSyncJwt({ secret, clerkUserId: owner, handle: machine.handle,
      gatewayUrl: config.publicUrl, runtimeSlot: 'primary', expiresInSec: 60 });
    return { machineId: machine.machineId, gatewayUrl: config.publicUrl, token: jwt.token };
  });
  const codes = createWhatsAppMatrixCodeLinks(deps.db, config.encryptionKey);
  const service = createWhatsAppService({ config, repository, agent, enabled, codes });
  const routes = createWhatsAppRoutes({ config, repository, service, publishableKey,
    admissionMiddleware: createAccountDeletionMutationGuard({ db: deps.db, env: deps.env,
      resolveOwner: (c) => c.get('whatsappOwner') as string | undefined }),
    authenticate: async (bearer) => {
      const verified = await clerkAuth.verify(bearer);
      return verified.authenticated && verified.userId ? verified.userId : null;
    },
  });
  return { routes: readRoutes(repository.getConnection, { codes, getConnection: repository.getConnection, disconnect: repository.disconnect, businessNumber })
    .route('/', routes), start: service.start, shutdown: service.shutdown };
}
