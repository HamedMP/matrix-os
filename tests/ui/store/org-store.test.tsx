// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { StoreInstallPlan, StoreOrgAction, StoreOrgStore } from "../../../packages/contracts/src/store/index.js";
import { OrgStore } from "../../../packages/ui/src/store/OrgStore.js";
import { OrgApprovalRequest } from "../../../packages/ui/src/store/OrgApprovalRequest.js";
import { createStoreClient, StoreRequestError, type StorePort } from "../../../packages/ui/src/store/store-port.js";

beforeAll(() => { HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); }; });
afterEach(cleanup);

function fixture(role: "admin" | "member", overrides: Partial<StoreOrgStore> = {}, serverPolicyRevision?: number, decision: unknown = {}, decideError?: string) {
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
      if (action.type === "decide" && decideError) throw new StoreRequestError(decideError as never);
      if (action.type === "decide") store = { ...store, queue: [], approved: action.decision === "approved" ? [{ listingId: "abc:mail-zero", name: "Mail Zero", enabled: true, revision: 1 }] : [] };
      if (action.type === "set_policy" && action.baseRevision !== (serverPolicyRevision ?? store.policyRevision)) throw new StoreRequestError("conflict");
      return action.type === "decide" ? decision : {};
    },
  } as unknown as StorePort;
  return { client: createStoreClient(port), actions };
}

const request = (overrides: Partial<StoreOrgStore["queue"][number]>): StoreOrgStore["queue"][number] => ({
  id: "6a1b2c3d-1111-4222-8333-444455556666", listingId: "abc:mail-zero", listingName: "Mail Zero", requester: "maya", reason: "", versionId: "abc:mail-zero@2", version: "2.0.0",
  scopes: ["gmail.send_email"], scopesDigest: "b".repeat(64), current: true, status: "pending", revision: 1, createdAt: "2026-12-08T03:00:00.000Z", ...overrides,
});

describe("Org store approvals name the release and its whole scope set (Codex r7 P0-2, P1-2)", () => {
  // Fault: the queue showed the first 32 scopes while Approve granted all of them.
  it("shows every scope the release asks for and the version the request is for", async () => {
    const scopes = Array.from({ length: 40 }, (_, i) => `gmail.scope_${i}`);
    const { client } = fixture("admin", { queue: [request({ scopes })] });
    render(<OrgStore client={client} orgId="org_acme" />);
    const list = await screen.findByRole("list", { name: "Mail Zero 2.0.0 can" });
    expect(list.querySelectorAll("li")).toHaveLength(40);
    expect(screen.getByText("gmail: scope 39")).toBeTruthy();
  });

  // UI review (8f11780da9): a newer release asking for the same or less access is covered, so the row
  // may not claim it isn't; the decision result (coversLive) says which.
  it("a request for an earlier release says a newer one is live and may ask for more access", async () => {
    const { client } = fixture("admin", { queue: [request({ current: false, version: "1.0.0" })] });
    render(<OrgStore client={client} orgId="org_acme" />);
    expect(await screen.findByText("A newer version is live. It may ask for more access.")).toBeTruthy();
    expect(screen.queryByText(/won't let it in/)).toBeNull();
  });

  it("a request from before requests named a release can only be declined", async () => {
    const { client } = fixture("admin", { queue: [request({ versionId: null, version: null })] });
    render(<OrgStore client={client} orgId="org_acme" />);
    expect(await screen.findByRole("button", { name: "Decline" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByText("This request doesn't say which version. Decline it and ask for a new one.")).toBeTruthy();
  });

  // Codex r8 P2-1: past the cap the platform refuses rather than drop approved access; the admin is told how to reset.
  it("an approval that would keep too much access says how to start over", async () => {
    const { client } = fixture("admin", { queue: [request({})] }, undefined, {}, "too_large");
    render(<OrgStore client={client} orgId="org_acme" />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect((await screen.findByRole("alert")).textContent).toBe("This app already has a lot of approved access. Switch it off under Approved by you, then approve this request again.");
  });

  it("after approving an earlier release, it says the live release is still blocked", async () => {
    const { client } = fixture("admin", { queue: [request({ current: false, version: "1.0.0" })] }, undefined, { status: "approved", versionId: "abc:mail-zero@2", coversLive: false });
    render(<OrgStore client={client} orgId="org_acme" />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Approved 1.0.0. The live version asks for more, so it still needs approval.")).toBeTruthy();
  });
});

// Codex r9 P1-2. Outcome: an admin cannot switch an approval back on from a list that is older than
// another admin's revocation. Fault: the Allowed toggle sent the listing and the wanted state only,
// so the platform had nothing to tell a stale list from a current one.
describe("The Allowed toggle sends the revision of the row it shows", () => {
  it("a list that is behind is refused, says so, and reloads; the reloaded row can then be switched", async () => {
    // The platform's row: switched on and taken away again by another admin since this list loaded.
    let server = { listingId: "abc:mail-zero", name: "Mail Zero", enabled: false, revision: 4 };
    let shown: StoreOrgStore = { org: { id: "org_acme", name: "Acme Studio" }, role: "admin", memberCount: 12, policy: "low_risk_instant", policyRevision: 3, queue: [], approved: [{ ...server, revision: 2 }] };
    const actions: StoreOrgAction[] = [];
    const port = {
      orgStore: async () => { const now = shown; shown = { ...shown, approved: [server] }; return now; },
      orgAction: async (_org: string, action: StoreOrgAction) => {
        actions.push(action);
        if (action.type !== "set_approval" || action.baseRevision !== server.revision) throw new StoreRequestError("conflict");
        server = { ...server, enabled: action.enabled, revision: server.revision + 1 };
        shown = { ...shown, approved: [server] };
        return { ok: true };
      },
    } as unknown as StorePort;
    render(<OrgStore client={createStoreClient(port)} orgId="org_acme" />);

    fireEvent.click(await screen.findByRole("checkbox", { name: "Allowed" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Changed elsewhere · Review");
    expect(actions).toEqual([{ type: "set_approval", listingId: "abc:mail-zero", enabled: true, baseRevision: 2 }]);
    expect(server.enabled).toBe(false);

    // The list was read again, so the next switch names the current row.
    await waitFor(() => expect((screen.getByRole("checkbox", { name: "Allowed" }) as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("checkbox", { name: "Allowed" }));
    await waitFor(() => expect((screen.getByRole("checkbox", { name: "Allowed" }) as HTMLInputElement).checked).toBe(true));
    expect(actions[1]).toEqual({ type: "set_approval", listingId: "abc:mail-zero", enabled: true, baseRevision: 4 });
  });
});

describe("Org store (79.24, 79.25)", () => {
  it("an admin sees the queue with reason and scopes, approves in one click, and the app moves to Approved by you", async () => {
    const { client, actions } = fixture("admin");
    render(<OrgStore client={client} orgId="org_acme" />);
    expect(await screen.findByRole("heading", { name: /Acme Studio store · 12 members · you are an admin/ })).toBeTruthy();
    expect(screen.getByText("Invoices go out from here")).toBeTruthy();
    expect(screen.getByText("gmail: send email")).toBeTruthy();
    expect(screen.queryByText(/Approved by you/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Approved by you · 1 broad-access app")).toBeTruthy();
    // Codex r7 P0-2: the approval names the release and the exact scope set the admin was shown.
    expect(actions).toEqual([{ type: "decide", requestId: "6a1b2c3d-1111-4222-8333-444455556666", baseRevision: 1, decision: "approved", versionId: "abc:mail-zero@1", scopesDigest: "a".repeat(64) }]);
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
    render(<OrgApprovalRequest client={client} plan={plan} onStale={() => undefined} />);
    expect(screen.getByRole("heading", { name: "Acme Studio approves public apps first" })).toBeTruthy();
    expect(screen.getByText(/The admin will see it can: Gmail \(send email\)/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "For client invoices" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask Acme Studio to approve Mail Zero" }));
    expect(await screen.findByText(/Request sent/)).toBeTruthy();
    expect(actions).toEqual([{ type: "request", listingId: "abc:mail-zero", reason: "For client invoices" }]);
  });

  // Codex r9 P2-2. Outcome: the admin is asked about the release whose access the member read.
  // Fault: the request named no release, so one sent after the publisher shipped a new version was
  // filed for that version, with access the member was never shown.
  it("the request names the release the plan's access is for; if a newer one is live it is not sent and the member is shown the new plan", async () => {
    const plan = { planId: "6a1b2c3d-1111-4222-8333-444455556666", planRevision: 1, listingId: "abc:mail-zero", slug: "mail-zero", name: "Mail Zero", version: "1.0.0", computer: { name: "Maya's Matrix", version: "1" }, integrations: [], permissions: [{ service: "gmail", serviceName: "Gmail", actions: ["send_email"] }], firstParty: false, alreadyInstalled: false, incompatible: null, expiresAt: "2026-12-08T04:00:00.000Z", org: { id: "org_acme", name: "Acme Studio", decision: "approval_required" as const, reasons: ["gmail"], versionId: "abc:mail-zero@1" } } satisfies StoreInstallPlan;
    const sent: StoreOrgAction[] = [];
    // The platform as it answers once version 2 is live: a request for version 1 is a conflict.
    const client = createStoreClient({ orgAction: async (_org: string, action: StoreOrgAction) => { sent.push(action); throw new StoreRequestError("conflict"); } } as unknown as StorePort);
    let refreshed = 0;
    render(<OrgApprovalRequest client={client} plan={plan} onStale={() => { refreshed += 1; }} />);
    fireEvent.click(screen.getByRole("button", { name: "Ask Acme Studio to approve Mail Zero" }));
    expect((await screen.findByRole("alert")).textContent).toBe("A newer version of Mail Zero came out. See what it asks for before you ask Acme Studio.");
    expect(sent).toEqual([{ type: "request", listingId: "abc:mail-zero", versionId: "abc:mail-zero@1", reason: "" }]);
    // The stale plan cannot be asked for again; the member moves to the current one.
    expect((screen.getByRole("button", { name: "Ask Acme Studio to approve Mail Zero" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show the new version" }));
    expect(refreshed).toBe(1);
  });
});
