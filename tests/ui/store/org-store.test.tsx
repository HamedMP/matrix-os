// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { StoreInstallPlan, StoreOrgAction, StoreOrgStore } from "../../../packages/contracts/src/store/index.js";
import { OrgStore } from "../../../packages/ui/src/store/OrgStore.js";
import { OrgApprovalRequest } from "../../../packages/ui/src/store/OrgApprovalRequest.js";
import { createStoreClient, StoreRequestError, type StorePort } from "../../../packages/ui/src/store/store-port.js";

beforeAll(() => { HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); }; });
afterEach(cleanup);

function fixture(role: "admin" | "member", overrides: Partial<StoreOrgStore> = {}, serverPolicyRevision?: number) {
  let store: StoreOrgStore = {
    org: { id: "org_acme", name: "Acme Studio" }, role, memberCount: 12, policy: "low_risk_instant", policyRevision: 3,
    queue: [{ id: "6a1b2c3d-1111-4222-8333-444455556666", listingId: "abc:mail-zero", listingName: "Mail Zero", requester: "maya", reason: "Invoices go out from here", versionId: "abc:mail-zero@1", version: "1.0.0", scopes: ["gmail.send_email"], scopesDigest: "a".repeat(64), current: true, status: "pending", revision: 1, createdAt: "2026-12-08T03:00:00.000Z" }],
    approved: [], ...overrides,
  };
  const actions: StoreOrgAction[] = [];
  const port = {
    orgStore: async () => store,
    orgAction: async (_org: string, action: StoreOrgAction) => {
      actions.push(action);
      if (action.type === "decide") store = { ...store, queue: [], approved: action.decision === "approved" ? [{ listingId: "abc:mail-zero", name: "Mail Zero", enabled: true, revision: 1 }] : [] };
      if (action.type === "set_policy" && action.baseRevision !== (serverPolicyRevision ?? store.policyRevision)) throw new StoreRequestError("conflict");
      return {};
    },
  } as unknown as StorePort;
  return { client: createStoreClient(port), actions };
}

describe("Org store (79.24, 79.25)", () => {
  it("an admin sees the queue with reason and scopes, approves in one click, and the app moves to Approved by you", async () => {
    const { client, actions } = fixture("admin");
    render(<OrgStore client={client} orgId="org_acme" />);
    expect(await screen.findByRole("heading", { name: /Acme Studio store · 12 members · you are an admin/ })).toBeTruthy();
    expect(screen.getByText("Invoices go out from here")).toBeTruthy();
    expect(screen.getByText("Can: gmail: send email")).toBeTruthy();
    expect(screen.queryByText(/Approved by you/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Approved by you · 1 broad-access app")).toBeTruthy();
    expect(actions).toEqual([{ type: "decide", requestId: "6a1b2c3d-1111-4222-8333-444455556666", baseRevision: 1, decision: "approved" }]);
    expect(screen.getByText("No requests are waiting.")).toBeTruthy();
  });

  it("a member sees only their requests and no policy controls; a stale policy change says Changed elsewhere", async () => {
    const member = fixture("member");
    const { unmount } = render(<OrgStore client={member.client} orgId="org_acme" />);
    expect(await screen.findByRole("heading", { name: /Acme Studio store · 12 members$/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    unmount();
    const admin = fixture("admin", {}, 4);
    render(<OrgStore client={admin.client} orgId="org_acme" />);
    fireEvent.click(await screen.findByRole("radio", { name: /Anything allowed/ }));
    expect(await screen.findByText("Changed elsewhere · Review")).toBeTruthy();
    expect(admin.actions).toEqual([{ type: "set_policy", baseRevision: 3, policy: "anything" }]);
  });

  it("a member asks the org to approve a broad app with a reason; the dialog says who decides", async () => {
    const { client, actions } = fixture("member");
    const plan = { planId: "6a1b2c3d-1111-4222-8333-444455556666", planRevision: 1, listingId: "abc:mail-zero", slug: "mail-zero", name: "Mail Zero", version: "1.0.0", computer: { name: "Maya's Matrix", version: "1" }, integrations: [], permissions: [{ service: "gmail", serviceName: "Gmail", actions: ["send_email"] }], firstParty: false, alreadyInstalled: false, incompatible: null, expiresAt: "2026-12-08T04:00:00.000Z", org: { id: "org_acme", name: "Acme Studio", decision: "approval_required" as const, reasons: ["gmail"] } } satisfies StoreInstallPlan;
    render(<OrgApprovalRequest client={client} plan={plan} />);
    expect(screen.getByRole("heading", { name: "Acme Studio approves public apps first" })).toBeTruthy();
    expect(screen.getByText(/The admin will see it can: Gmail \(send email\)/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "For client invoices" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask Acme Studio to approve Mail Zero" }));
    expect(await screen.findByText(/Request sent/)).toBeTruthy();
    expect(actions).toEqual([{ type: "request", listingId: "abc:mail-zero", reason: "For client invoices" }]);
  });
});
