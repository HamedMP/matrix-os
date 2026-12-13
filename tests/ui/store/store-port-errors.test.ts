import { describe, expect, it } from "vitest";
import type { StoreOrgAction } from "../../../packages/contracts/src/store/index.js";
import { createStoreClient, storeRequestErrorFromBody, type StorePort } from "../../../packages/ui/src/store/store-port.js";

const block = { org: { id: "org_acme", name: "Acme Studio" }, listingId: "abc123:garden", versionId: "release-2" };

// Codex r7 new P1-2. Outcome: My apps and the install dialog can offer "ask your organization" for
// the exact release that was refused. Fault: the client dropped the refusal's org, listing and
// release (so no request could name them), or put an unvalidated server object into UI state.
describe("an org refusal read by the Store client", () => {
  it("carries the validated block on both approval refusals", () => {
    expect(storeRequestErrorFromBody(423, { error: "org_approval_required", block })).toMatchObject({ code: "org_approval_required", block });
    expect(storeRequestErrorFromBody(423, { error: "approval_required", block })).toMatchObject({ code: "approval_required", block });
  });

  it("drops a block that is not exactly the contract's, and keeps the code", () => {
    for (const bad of [{ ...block, scopes: ["gmail.send_email"] }, { ...block, listingId: "../etc" }, { org: block.org }, "org_acme", null]) {
      const error = storeRequestErrorFromBody(423, { error: "org_approval_required", block: bad });
      expect(error.code).toBe("org_approval_required");
      expect(error.block).toBeUndefined();
    }
  });

  it("reads a block on no other answer", () => {
    expect(storeRequestErrorFromBody(409, { error: "conflict", block }).block).toBeUndefined();
    // Codex r9 (r8 P3-1 partial): an approval code on any status but 423 is not an org refusal.
    expect(storeRequestErrorFromBody(400, { error: "approval_required", block })).toMatchObject({ code: "approval_required", block: undefined });
    expect(storeRequestErrorFromBody(409, { error: "org_approval_required", block }).block).toBeUndefined();
    expect(storeRequestErrorFromBody(500, { block })).toMatchObject({ code: "unknown" });
    expect(storeRequestErrorFromBody(500, { block }).block).toBeUndefined();
  });

  it("the request for the blocked release reaches the host with its versionId", async () => {
    const sent: unknown[] = [];
    const client = createStoreClient({ orgAction: async (orgId: string, action: StoreOrgAction) => { sent.push([orgId, action]); return { ok: true }; } } as unknown as StorePort);
    await client.orgAction(block.org.id, { type: "request", listingId: block.listingId, versionId: block.versionId, reason: "Needed for the launch" });
    expect(sent).toEqual([["org_acme", { type: "request", listingId: "abc123:garden", versionId: "release-2", reason: "Needed for the launch" }]]);
  });
});
