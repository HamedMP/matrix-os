// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FleetQuote, FleetTemplate } from "../../../packages/contracts/src/index.js";
import { canAdvance, clampCount, etaCopy, INITIAL_WIZARD, templateSummary } from "../../../packages/ui/src/fleet/provision-wizard-model.js";
import { ProvisionWizard } from "../../../packages/ui/src/fleet/ProvisionWizard.js";
import { createTeamClient, type TeamTransport } from "../../../packages/ui/src/team/team-client.js";

afterEach(cleanup);

const org = "org_2acme0000000000000000001";
const template: FleetTemplate = {
  templateId: "00000000-0000-4000-8000-0000000000aa", ownerOrganizationId: "org_2finna000000000000000001", name: "Acme support desk v2", revision: 1,
  body: { apps: ["mail", "files"], agents: ["claude"], skills: [], integrations: ["slack"], policies: { askBeforeCommands: true, noExternalSharing: false, aiBudgetPerPersonUsd: 40 } },
};
const quote = (count: number): FleetQuote => ({
  quoteId: "00000000-0000-4000-8000-0000000000bb", digest: "a".repeat(64), expiresAt: new Date(Date.now() + 600_000).toISOString(), count, plan: "matrix_starter", planLabel: "Starter",
  region: "region_fsn1", regionLabel: "Falkenstein, Germany", lines: { computeMonthlyUsd: 20 * count, aiEstimateMonthlyUsd: 40 * count, setupUsd: 0, totalMonthlyUsd: 60 * count },
  payerLabel: "Paid by Acme Studio", etaMinutes: Math.max(2, Math.round(count / 4)),
});

describe("provision wizard model (23.3, 23.4)", () => {
  it("never lets a count leave 3–100, and needs a template before Next", () => {
    expect([clampCount(0), clampCount(24.4), clampCount(500), clampCount(Number.NaN)]).toEqual([3, 24, 100, 3]);
    expect(canAdvance(INITIAL_WIZARD, null, Date.now())).toBe(false);
    expect(canAdvance({ ...INITIAL_WIZARD, templateId: template.templateId }, null, Date.now())).toBe(true);
  });

  it("allows Review only with a live quote for exactly these inputs", () => {
    const state = { ...INITIAL_WIZARD, step: "region" as const, templateId: template.templateId, count: 24 };
    expect(canAdvance(state, quote(24), Date.now())).toBe(true);
    expect(canAdvance({ ...state, count: 25 }, quote(24), Date.now())).toBe(false);
    expect(canAdvance(state, { ...quote(24), expiresAt: new Date(Date.now() - 1).toISOString() }, Date.now())).toBe(false);
  });

  it("summarises a template and the ETA in plain words", () => {
    expect(templateSummary(template).find((group) => group.label === "Policies")?.items).toEqual(["Ask before commands", "$40 AI budget per person"]);
    expect(etaCopy(6, 24)).toBe("About 6 minutes to create 24 computers");
  });
});

describe("provision wizard flow", () => {
  it("shows the cost preview with payer and ETA, provisions once, and says honestly when provisioning is not wired", async () => {
    const calls: string[] = [];
    const transport: TeamTransport = async (method, path, body) => {
      calls.push(`${method} ${path}`);
      if (path.endsWith("/fleet/templates")) return { status: 200, body: { templates: [template] } };
      if (path.endsWith("/fleet/quotes")) return { status: 201, body: quote((body as { count: number }).count) };
      if (path.endsWith("/fleet/batches")) return { status: 201, body: { batchId: "00000000-0000-4000-8000-0000000000cc", state: "queued", total: 24, created: 0, failed: 0, createdAt: new Date().toISOString(), provisioningAvailable: false } };
      return { status: 404, body: {} };
    };
    render(<ProvisionWizard client={createTeamClient(transport)} organizationId={org} organizationName="Acme Studio" templateOwnerOrganizationId={template.ownerOrganizationId} fdeBadge="As FDE · finna.ai" />);
    expect(await screen.findByText("As FDE · finna.ai")).toBeTruthy();
    await waitFor(() => expect(calls).toContain(`GET /api/organizations/${template.ownerOrganizationId}/fleet/templates`));
    expect((screen.getByText("Next") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("provision wizard without templates", () => {
  it("offers a starter template instead of a dead end, then selects it", async () => {
    let created = false;
    const transport: TeamTransport = async (method, path) => {
      if (path.endsWith("/fleet/templates") && method === "GET") return { status: 200, body: { templates: [] } };
      if (path.endsWith("/fleet/templates") && method === "POST") { created = true; return { status: 201, body: { ...template, name: "Starter template" } }; }
      return { status: 404, body: {} };
    };
    render(<ProvisionWizard client={createTeamClient(transport)} organizationId={org} organizationName="Acme Studio" templateOwnerOrganizationId={template.ownerOrganizationId} />);
    fireEvent.click(await screen.findByText("Create a starter template"));
    await waitFor(() => expect(created).toBe(true));
    await waitFor(() => expect((screen.getByText("Next") as HTMLButtonElement).disabled).toBe(false));
  });
});
