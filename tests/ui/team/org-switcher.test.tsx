// @vitest-environment jsdom
import React from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrganizationManagementSummary } from "../../../packages/contracts/src/organization-management.js";
import { deriveOrgSwitcher } from "../../../packages/ui/src/team/org-switcher-model.js";
import { OrgSwitcherMenuContent } from "../../../packages/ui/src/team/OrgSwitcherMenuContent.js";

afterEach(cleanup);

const northwind: OrganizationManagementSummary = { organizationId: "org_2north000000000000000001", name: "Northwind", slug: "northwind", role: "org:admin", memberCount: 12, aiSubmission: "members", membershipEpoch: 3 };
const acme: OrganizationManagementSummary = { organizationId: "org_2acme0000000000000000001", name: "Acme Studio", slug: "acme", role: "org:member", memberCount: 1, aiSubmission: "members", membershipEpoch: 1 };

describe("org switcher model (spec 2789 A4, frame 23.1)", () => {
  it("groups Personal and your organizations with role and member count", () => {
    const view = deriveOrgSwitcher({ organizations: [northwind, acme], activeOrganizationId: northwind.organizationId });
    expect(view.groups.map((group) => group.label)).toEqual(["Personal", "Your organizations"]);
    expect(view.groups[1]!.items.map((item) => item.detail)).toEqual(["Admin · 12 members", "Member · 1 member"]);
    expect(view).toMatchObject({ activeLabel: "Northwind", memberLabel: "12 members", admin: true, value: northwind.organizationId });
  });

  it("shows customer orgs as FDE only when there are some, and never twice", () => {
    expect(deriveOrgSwitcher({ organizations: [northwind], activeOrganizationId: null, customers: [] }).groups.map((group) => group.id)).toEqual(["personal", "organizations"]);
    const view = deriveOrgSwitcher({
      organizations: [northwind, acme], activeOrganizationId: null,
      customers: [{ organizationId: acme.organizationId, name: "Acme Studio", state: "active", computerCount: 24 }, { organizationId: "org_2pend00000000000000000001", name: "Globex", state: "invited" }],
    });
    expect(view.groups.map((group) => group.label)).toEqual(["Personal", "Your organization", "Customers · as FDE"]);
    expect(view.groups[2]!.items.map((item) => item.detail)).toEqual(["FDE · 24 computers", "Invited as FDE"]);
    expect(view).toMatchObject({ activeLabel: "Personal", value: "personal", admin: false });
  });

  it("renders the same menu on both tones and selects through the host", () => {
    for (const tone of ["web", "electron"] as const) {
      const onSelect = vi.fn();
      render(<DropdownMenu.Root defaultOpen><OrgSwitcherMenuContent tone={tone} zIndex={10} organizations={[northwind, acme]} organizationId={northwind.organizationId}
        renderMark={(name) => <span>{name[0]}</span>} onSelect={onSelect} onOpenInvite={vi.fn()} /></DropdownMenu.Root>);
      expect(screen.getByText("Your organizations")).toBeTruthy();
      fireEvent.click(screen.getByRole("menuitemradio", { name: /Personal/ }));
      expect(onSelect).toHaveBeenCalledWith(null);
      cleanup();
    }
  });
});
