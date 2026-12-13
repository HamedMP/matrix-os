import { describe, expect, it } from "vitest";
import { StoreOrgActionSchema, type StoreOrgAction } from "../../../packages/contracts/src/store/index.js";
import { STORE_CLIENT_HEADERS, StoreRequestError, createStoreClient, type StorePort } from "../../../packages/ui/src/store/store-port.js";

/**
 * ENG-764 Codex r10 P1-2 (client half). Outcome: an org admin on a new Desktop app or Web shell
 * can still take an approval away on a computer whose gateway is older.
 * Fault: the Allowed toggle sends `baseRevision`; a gateway from before it validates the action
 * strictly and answers `invalid_request` before the platform sees it, so the revocation never
 * arrived. Switching off is retried once without the revision (it can only remove access).
 * Switching on is never retried: without the revision a stale list could undo a revocation.
 */
const LISTING = "abc123:mail-zero";
/** The org action as a gateway from before `baseRevision` validates it. */
const FirstSetApprovalSchema = StoreOrgActionSchema.options[3]!.omit({ baseRevision: true }).strict();

function olderGateway() {
  const sent: StoreOrgAction[] = [];
  const port = {
    orgAction: async (_org: string, action: StoreOrgAction) => {
      sent.push(action);
      if (!FirstSetApprovalSchema.safeParse(action).success) throw new StoreRequestError("invalid_request");
      return { ok: true, revision: 5 };
    },
  } as unknown as StorePort;
  return { client: createStoreClient(port), sent };
}

describe("an approval switch sent to a gateway from before row revisions", () => {
  it("takes the approval away: the refused revocation is sent once more without the revision", async () => {
    const { client, sent } = olderGateway();
    expect(await client.orgAction("org_acme", { type: "set_approval", listingId: LISTING, enabled: false, baseRevision: 4 })).toEqual({ ok: true, revision: 5 });
    expect(sent).toEqual([
      { type: "set_approval", listingId: LISTING, enabled: false, baseRevision: 4 },
      { type: "set_approval", listingId: LISTING, enabled: false },
    ]);
  });

  it("does not switch an approval on without the revision", async () => {
    const { client, sent } = olderGateway();
    await expect(client.orgAction("org_acme", { type: "set_approval", listingId: LISTING, enabled: true, baseRevision: 4 })).rejects.toMatchObject({ code: "invalid_request" });
    expect(sent).toEqual([{ type: "set_approval", listingId: LISTING, enabled: true, baseRevision: 4 }]);
  });

  it("retries nothing else: another refusal, or another action, is reported as it is", async () => {
    const sent: StoreOrgAction[] = [];
    const refusing = (code: "conflict" | "invalid_request") => createStoreClient({ orgAction: async (_org: string, action: StoreOrgAction) => { sent.push(action); throw new StoreRequestError(code); } } as unknown as StorePort);
    await expect(refusing("conflict").orgAction("org_acme", { type: "set_approval", listingId: LISTING, enabled: false, baseRevision: 4 })).rejects.toMatchObject({ code: "conflict" });
    await expect(refusing("invalid_request").orgAction("org_acme", { type: "set_policy", baseRevision: 2, policy: "anything" })).rejects.toMatchObject({ code: "invalid_request" });
    expect(sent).toHaveLength(2);
  });
});

describe("the answer shape a Store client asks the gateway for", () => {
  it("is shape 2, in one header both hosts send", () => {
    expect(STORE_CLIENT_HEADERS).toEqual({ "x-matrix-store-client-shape": "2" });
  });

  it("reads My apps and a blocked plan from a gateway that does not add the newer fields", async () => {
    const installed = { items: [{ slug: "garden", listingId: LISTING, name: "Garden", version: "1.0.0", creator: { kind: "person", name: "sam" }, icon: { type: "system", slug: "app" }, worksWith: [], launchPath: "apps/garden", firstParty: false }], nextCursor: null, computer: { name: "Maya's Matrix" } };
    const plan = {
      planId: "11111111-2222-4333-8444-555555555555", planRevision: 1, listingId: LISTING, slug: "garden", name: "Garden", version: "1.0.0", computer: { name: "Maya's Matrix", version: "2026.12.1" },
      integrations: [], permissions: [], firstParty: false, alreadyInstalled: false, org: { id: "org_acme", name: "Acme Studio", decision: "approval_required", reasons: [] }, incompatible: null, expiresAt: "2026-12-10T10:00:00.000Z",
    };
    const client = createStoreClient({ installed: async () => installed, installPlan: async () => plan } as unknown as StorePort);
    const signal = new AbortController().signal;
    expect((await client.installed(signal)).items[0]?.pendingPublication).toBeUndefined();
    expect((await client.installPlan(LISTING, signal)).org).toEqual(plan.org);
  });
});
