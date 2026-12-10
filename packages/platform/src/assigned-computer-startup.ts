import { sql } from "kysely";
import type { Dispatcher } from "undici";
import { createAssignedComputerProvisioner, desktopMoveSignature } from "@matrix-os/contracts/work-computer-host";
import { WorkComputerPriceSchema } from "@matrix-os/contracts/work-computers";
import { createAssignedComputerRoutes } from "./assigned-computer-routes.js";
import { createCoreRepoMachineAuthenticator } from "./core-repo/startup.js";
import { getBillingCustomerByClerkUserId, getBillingSubscription, getRunningUserMachineByClerkId, getUserMachine, type PlatformDB } from "./db.js";
import { resolveEffectiveBillingEntitlementForSlot } from "./billing-entitlement-resolver.js";
import { PublicIPv4Schema } from "./customer-vps-schema.js";
import { buildPlatformVerificationToken } from "./platform-token.js";
import type { CustomerVpsService } from "./customer-vps-types.js";
import type { PlatformOrganizations } from "./organizations/wiring.js";

/** Only an already funded, exact-slot subscription can dispatch a hosted employee VM.
 * A job needs a provider-enforced shutdown contract. The development provider implements that lifecycle. */
export function assignedComputerRoutes(options: {
  db: PlatformDB; env: NodeJS.ProcessEnv; platformSecret: string; personal?: CustomerVpsService;
  organizations?: PlatformOrganizations; dispatcher?: Dispatcher;
}) {
  const { db, env, organizations } = options;
  const provider = options.personal && env.MATRIX_WORK_COMPUTER_PROVIDER === "hosted" ? createAssignedComputerProvisioner({
    personal: options.personal,
    async funding(target, payer) {
      if (target.kind !== "employee" || !target.organizationId) throw new Error("Hosted job funding unavailable");
      const now = new Date();
      const [subscription, entitlement, home] = await Promise.all([
        getBillingSubscription(db, target.ownerId, target.runtimeSlot, now.toISOString()),
        resolveEffectiveBillingEntitlementForSlot(db, target.ownerId, now, target.runtimeSlot, env),
        getRunningUserMachineByClerkId(db, target.ownerId, "primary"),
      ]);
      if (!home || home.provisioningClass !== "customer" || !subscription || subscription.status !== "active"
        || subscription.billingInterval !== "monthly" || subscription.priceIntervalCount !== 1 || subscription.priceQuantity !== 1
        || subscription.priceCurrency?.toLowerCase() !== "usd" || subscription.priceUnitAmountMinor == null
        || !entitlement || entitlement.source !== "stripe" || entitlement.stripeSubscriptionId !== subscription.stripeSubscriptionId
        || entitlement.defaultServerType === "metal") throw new Error("Slot funding unavailable");
      if (payer === "organization") {
        const membership = await organizations?.repository.getMembership({ actorId: target.ownerId, organizationId: target.organizationId });
        const account = await sql<{ stripe_customer_id: string }>`SELECT stripe_customer_id FROM organization_billing_accounts
          WHERE organization_id = ${target.organizationId} AND state = 'active'`.execute(db.executor);
        if (membership?.state !== "active" || membership.role !== "org:admin" || account.rows[0]?.stripe_customer_id !== subscription.stripeCustomerId) {
          throw new Error("Organization funding unavailable");
        }
      } else if ((await getBillingCustomerByClerkUserId(db, target.ownerId))?.stripeCustomerId !== subscription.stripeCustomerId) {
        throw new Error("Owner funding unavailable");
      }
      const terms = WorkComputerPriceSchema.parse({ provider: "hosted", payer, payerId: payer === "owner" ? target.ownerId : target.organizationId,
        currency: "USD", size: entitlement.defaultServerType, region: env.HETZNER_LOCATION || "nbg1", period: "month",
        estimateMinor: subscription.priceUnitAmountMinor, capMinor: subscription.priceUnitAmountMinor, durationSeconds: null });
      return { handle: home.handle, clerkUserId: target.ownerId, terms };
    },
  }) : undefined;
  return createAssignedComputerRoutes({
    authenticate: createCoreRepoMachineAuthenticator(db, options.platformSecret),
    currentMember: async (actorId, organizationId) => await organizations?.projection.isCurrentMember({ actorId, organizationId }) === true,
    provisioner: provider && { ...provider, async status(target, machineId) {
      const row = await getUserMachine(db, machineId);
      if (!row || row.runtimeSlot !== target.runtimeSlot || row.clerkUserId !== target.ownerId || row.provisioningClass !== "customer") return "unavailable";
      return row.status === "running" || row.status === "provisioning" ? row.status : "unavailable";
    } },
    async move(input) {
      const machine = await getUserMachine(db, input.machineId);
      if (!machine || machine.clerkUserId !== input.ownerId || machine.runtimeSlot !== input.runtimeSlot || machine.status !== "running"
        || machine.provisioningClass !== "customer" || machine.substrate !== "vps" || machine.hetznerServerId === null
        || Date.parse(input.expiresAt) <= Date.now()) throw new Error("Desktop unavailable");
      const address = PublicIPv4Schema.parse(machine.publicIPv4);
      const body = JSON.stringify(input);
      const signature = desktopMoveSignature(buildPlatformVerificationToken(machine.handle, options.platformSecret), body);
      const response = await fetch(`https://${address}/api/internal/assigned-computers/desktop-move`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(3000), headers: {
          "content-type": "application/json", "x-matrix-desktop-signature": signature,
        }, body, ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
      });
      await response.body?.cancel();
      if (response.status !== 204) throw new Error("Desktop unavailable");
    },
  });
}
