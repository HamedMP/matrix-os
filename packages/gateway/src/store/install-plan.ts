import { randomUUID } from "node:crypto";
import { StoreError, type StoreInstallPlan, type StoreListingView } from "@matrix-os/contracts/store";
import { StoreCatalogCache } from "./catalog-cache.js";
import { storeIncompatibility } from "./compatibility.js";
import type { StorePlatformClient } from "./platform-client.js";
import { storeScopesDigest } from "./scope-digest.js";

export const PLAN_TTL_MS = 10 * 60_000;
export const PLAN_CACHE_MAX = 32;

export interface StoredPlan { plan: StoreInstallPlan; listing: StoreListingView }

export type StoreOrgGate = NonNullable<StoreInstallPlan["org"]>;
/** The org's current answer: its gate, null outside an org, or "unavailable" when it cannot be read. */
export type StoreOrgDecision = StoreOrgGate | null | "unavailable";
/**
 * The org's answer and the release the platform judged (null: it named none). `otherScopes`: the
 * platform refused because its release declares another scope set than the one that was named.
 */
interface Judged { decision: StoreOrgDecision; versionId: string | null; otherScopes?: true }
/** What an install plan shows of a listing: its id and the access it declares. */
type ShownListing = { id: string; worksWith: readonly { id: string; actions: readonly string[] }[] };

/**
 * The org gate for installs (R-OR-2, R-OR-5), asked of the platform every time: when a plan is
 * made, when its install starts, when the install job runs or resumes, and once more right before
 * a downloaded release is published. The member's first org governs. Only a gateway with no
 * platform, or a member of no org, has no gate. A lookup that fails is "unavailable", never "no
 * gate": an outage or a misconfigured platform must not let an install through that an admin has
 * not allowed.
 *
 * An approval is for a release (R-OR-3). Before anything is downloaded the live release is judged.
 * Once the computer holds a release it names it (`versionId`), and only an answer about that same
 * release counts: one about any other release is "unavailable".
 *
 * A Made by Matrix app is granted from this computer's bundled catalog, not from a download. Its
 * questions name the scope set that catalog declares (`scopesDigest`, starterRelease): the
 * platform refuses when the release it stored declares another, and only an answer that repeats
 * the digest counts. Anything else is "unavailable": an approval is never taken to cover access
 * the platform did not judge.
 *
 * A community plan and its start name the scope set the plan shows, the same way (`decideShown`,
 * `requireShown`): the access in the dialog is then the access of the release the gate judged.
 */
export function createStoreInstallApproval(platform: Pick<StorePlatformClient, "orgs" | "orgGate"> | null | undefined) {
  async function judge(listingId: string, versionId?: string, scopesDigest?: string): Promise<Judged> {
    if (!platform) return { decision: null, versionId: null };
    if (!platform.orgs || !platform.orgGate) return { decision: "unavailable", versionId: null };
    try {
      const [org] = await platform.orgs();
      if (!org) return { decision: null, versionId: null };
      const gate = await platform.orgGate(org.id, listingId, versionId, scopesDigest);
      if (versionId !== undefined && gate.versionId !== versionId) {
        console.warn("[store] org install policy answered for another release");
        return { decision: "unavailable", versionId: null };
      }
      if (scopesDigest !== undefined && gate.scopesDigest !== scopesDigest) {
        console.warn("[store] org install policy did not judge this computer's scope set");
        return { decision: "unavailable", versionId: null };
      }
      // A refusal names the release that was judged, so a plan made from it can ask for exactly
      // that release (StoreInstallPlan `org.versionId`). An allowed install has nothing to ask for.
      const judged = gate.decision === "approval_required" && gate.versionId !== null ? { versionId: gate.versionId } : {};
      return { decision: { id: org.id, name: org.name, decision: gate.decision, reasons: gate.reasons, ...judged }, versionId: gate.versionId };
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      // The platform's own "the Store is paused" is an answer for the owner, not an unreadable policy.
      if (error.code === "paused") throw error;
      console.warn("[store] org install policy unavailable", error.code);
      // The platform's `conflict` to a question that named a scope set: its release declares another.
      return { decision: "unavailable", versionId: null, ...(error.code === "conflict" && scopesDigest !== undefined ? { otherScopes: true as const } : {}) };
    }
  }
  async function judgeShown(listing: ShownListing): Promise<Judged> {
    const judged = await judge(listing.id, undefined, storeScopesDigest(listing.worksWith));
    if (judged.otherScopes) throw new StoreError("conflict");
    return judged;
  }
  function refuse(listingId: string, { decision, versionId: judged }: Judged, refusal: "approval_required" | "org_approval_required"): void {
    if (decision === "unavailable") throw new StoreError("unavailable");
    if (decision?.decision !== "approval_required") return;
    throw new StoreError(refusal, undefined, judged ? { block: { org: { id: decision.id, name: decision.name }, listingId, versionId: judged } } : undefined);
  }
  const decide = async (listingId: string, versionId?: string, scopesDigest?: string): Promise<StoreOrgDecision> => (await judge(listingId, versionId, scopesDigest)).decision;
  return {
    decide,
    /**
     * Throws unless the listing may be installed right now: `unavailable` (retryable) when the
     * policy cannot be read, `approval_required` when the org has not approved it. An update
     * refuses with `org_approval_required` instead: there `approval_required` already means the
     * owner's own permission prompt, which the owner can answer and this they cannot.
     *
     * The refusal carries the org, the listing and the release the platform judged
     * (StoreOrgApprovalBlock), so the member can ask for exactly that release.
     */
    async require(listingId: string, versionId?: string, refusal: "approval_required" | "org_approval_required" = "approval_required", scopesDigest?: string): Promise<void> {
      refuse(listingId, await judge(listingId, versionId, scopesDigest), refusal);
    },
    /**
     * The org's answer for a community listing as an install plan shows it. The plan's access is
     * read from the public listing and the gate judges the live release, and the two reads can
     * disagree (a listing read that is behind, a release going live in between). So the gate is
     * asked about the scope set the plan shows: `conflict` when the live release declares another,
     * and then no plan is made, because its access would not be what a request made from it asks
     * the admin for. The owner plans again from a fresh listing.
     */
    decideShown: async (listing: ShownListing): Promise<StoreOrgDecision> => (await judgeShown(listing)).decision,
    /** `require` for a stored plan's listing: `conflict` when the live release no longer declares what the plan showed. */
    async requireShown(listing: ShownListing): Promise<void> {
      refuse(listing.id, await judgeShown(listing), "approval_required");
    },
  };
}

export type StoreInstallApproval = ReturnType<typeof createStoreInstallApproval>;

/**
 * Install plans (R-IN-1): every dialog comes from a fresh plan for this computer. Plans are held in a
 * bounded LRU (32, 10 min); a start must name the live plan id and revision or it is a conflict.
 */
export function createStoreInstallPlans(options: {
  computer: { name: string; version: string };
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const cache = new StoreCatalogCache<StoredPlan>(PLAN_CACHE_MAX, PLAN_TTL_MS, now);
  return {
    create(listing: StoreListingView, minMatrixVersion: string | null = null, org: StoreOrgDecision = null): StoreInstallPlan {
      const computer = options.computer;
      const incompatible = storeIncompatibility(computer, minMatrixVersion);
      const plan: StoreInstallPlan = {
        planId: randomUUID(),
        planRevision: 1,
        listingId: listing.id,
        slug: listing.slug,
        name: listing.name,
        version: listing.version,
        computer,
        integrations: listing.worksWith,
        permissions: listing.worksWith.filter(s => s.actions.length > 0).map(s => ({ service: s.id, serviceName: s.name, actions: s.actions })),
        firstParty: listing.firstParty,
        alreadyInstalled: listing.installed,
        org: org === "unavailable" ? null : org,
        ...(org === "unavailable" ? { orgPolicy: "unavailable" as const } : {}),
        incompatible,
        expiresAt: new Date(now() + PLAN_TTL_MS).toISOString(),
      };
      cache.set(plan.planId, { plan, listing });
      return plan;
    },
    /** The plan a start names, or a typed error: expired/unknown plans and stale revisions are conflicts. */
    take(planId: string, planRevision: number): StoredPlan {
      const stored = cache.get(planId);
      if (!stored || !stored.fresh) throw new StoreError("conflict");
      if (stored.value.plan.planRevision !== planRevision) throw new StoreError("conflict");
      if (stored.value.plan.incompatible) throw new StoreError("incompatible");
      // The org's rules were unreadable when this plan was made: it was never cleared to install.
      if (stored.value.plan.orgPolicy === "unavailable") throw new StoreError("unavailable");
      // R-OR-5: an org member's broad install waits for the admin; the plan is resumed after approval.
      if (stored.value.plan.org?.decision === "approval_required") throw new StoreError("approval_required");
      return stored.value;
    },
  };
}

export type StoreInstallPlans = ReturnType<typeof createStoreInstallPlans>;
