// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { OrganizationPayer } from "../../../packages/contracts/src/index.js";
import { payerOptions, payerStatus } from "../../../packages/ui/src/fleet/payer-model.js";
import { PayerSettings } from "../../../packages/ui/src/fleet/PayerSettings.js";
import { createTeamClient, type TeamTransport } from "../../../packages/ui/src/team/team-client.js";

afterEach(cleanup);

const org = "org_2acme0000000000000000001";
const home = "org_2finna000000000000000001";
const now = Date.parse("2026-12-08T06:00:00.000Z");
const base: OrganizationPayer = {
  organizationId: org, payer: { kind: "customer", label: "Acme Studio pays" }, pending: null,
  canRequest: true, canDecide: false, billingAvailable: true, revision: 3,
};
const pending: OrganizationPayer = {
  ...base, revision: 4,
  pending: { kind: "fde_org", payerOrganizationId: home, label: "finna.ai pays and re-bills", requestedByName: "Hamed", expiresAt: "2026-12-15T06:00:00.000Z" },
};

describe("payer model (23.6)", () => {
  it("marks the current and waiting options and names who approves", () => {
    const options = payerOptions(pending, { organizationName: "Acme Studio", fdeOrganizationName: "finna.ai" });
    expect(options.map((option) => [option.label, option.current, option.pending])).toEqual([
      ["Acme Studio pays", true, false], ["finna.ai pays and re-bills", false, true],
    ]);
    const status = payerStatus(pending, { organizationName: "Acme Studio", now });
    expect(status).toMatchObject({ canChoose: false, canDecide: false });
    expect(status.pendingLine).toBe('Hamed asked to switch to "finna.ai pays and re-bills". Waiting for an admin at Acme Studio · expires in 7 days.');
    expect(payerStatus({ ...pending, canDecide: true }, { organizationName: "Acme Studio", now }).pendingLine).toMatch(/Approve or deny within 7 days/);
  });
});

describe("payer settings", () => {
  it("sends an FDE's choice as a request with the current revision and shows it waiting", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const transport: TeamTransport = async (method, path, body) => {
      calls.push([method, path, body]);
      return method === "GET" ? { status: 200, body: base } : { status: 202, body: pending };
    };
    render(<PayerSettings client={createTeamClient(transport)} organizationId={org} organizationName="Acme Studio" fdeOrganizationName="finna.ai" fdeBadge="Viewing as FDE" />);
    fireEvent.click(await screen.findByRole("radio", { name: /finna.ai pays and re-bills/ }));
    expect(await screen.findByText("Waiting for approval")).toBeTruthy();
    expect(calls.at(-1)).toEqual(["POST", `/api/organizations/${org}/payer`, { kind: "fde_org", revision: 3 }]);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("lets a customer admin approve, and shows the server's state after a lost race", async () => {
    let decided = false;
    const transport: TeamTransport = async (method, path) => {
      if (method === "POST" && path.endsWith("/payer/decide")) {
        decided = true;
        return { status: 409, body: { error: "Changed elsewhere" } };
      }
      return { status: 200, body: decided ? { ...base, revision: 6, canDecide: true } : { ...pending, canDecide: true } };
    };
    render(<PayerSettings client={createTeamClient(transport)} organizationId={org} organizationName="Acme Studio" />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Changed elsewhere");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Approve" })).toBeNull());
  });

  it("never shows a raw server message", async () => {
    const transport: TeamTransport = async (method) => method === "GET"
      ? { status: 200, body: base }
      : { status: 503, body: { error: "stripe: card_declined at /var/lib/billing" } };
    render(<PayerSettings client={createTeamClient(transport)} organizationId={org} organizationName="Acme Studio" />);
    fireEvent.click(await screen.findByRole("radio", { name: /re-bills/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Billing is unavailable. Try again.");
  });
});
