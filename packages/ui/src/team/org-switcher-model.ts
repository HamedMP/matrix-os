/**
 * Org switcher derivation (spec 2789 R-04, frame 23.1). One model feeds the
 * Web and Electron switchers: Personal, your organizations (role and member
 * count) and, from D1, customer orgs you serve as an FDE.
 */
import type { OrganizationManagementSummary } from "@matrix-os/contracts";

export interface FdeCustomerSummary {
  organizationId: string;
  name: string;
  /** "invited" renders as "Invited as FDE". */
  state: "active" | "invited";
  computerCount?: number;
}

export interface OrgSwitcherItem {
  value: string;
  name: string;
  detail: string;
  kind: "personal" | "organization" | "customer";
}

export interface OrgSwitcherGroup {
  id: "personal" | "organizations" | "customers";
  label: string;
  items: OrgSwitcherItem[];
}

export interface OrgSwitcherView {
  active: OrganizationManagementSummary | null;
  activeLabel: string;
  memberLabel: string;
  admin: boolean;
  value: string;
  groups: OrgSwitcherGroup[];
}

export const PERSONAL_VALUE = "personal";

export function memberCountLabel(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "member" : "members"}`;
}

function roleName(role: OrganizationManagementSummary["role"]): string {
  return role === "org:admin" ? "Admin" : "Member";
}

export function deriveOrgSwitcher(input: {
  organizations: readonly OrganizationManagementSummary[];
  activeOrganizationId: string | null;
  customers?: readonly FdeCustomerSummary[];
}): OrgSwitcherView {
  const active = input.activeOrganizationId
    ? input.organizations.find((organization) => organization.organizationId === input.activeOrganizationId) ?? input.organizations[0] ?? null
    : null;
  const customerIds = new Set((input.customers ?? []).map((customer) => customer.organizationId));
  const own = input.organizations.filter((organization) => !customerIds.has(organization.organizationId));
  const groups: OrgSwitcherGroup[] = [
    { id: "personal", label: "Personal", items: [{ value: PERSONAL_VALUE, name: "Personal", detail: "Your private workspace", kind: "personal" }] },
  ];
  if (own.length > 0) {
    groups.push({
      id: "organizations",
      label: own.length === 1 ? "Your organization" : "Your organizations",
      items: own.map((organization) => ({
        value: organization.organizationId,
        name: organization.name,
        detail: `${roleName(organization.role)} · ${memberCountLabel(organization.memberCount)}`,
        kind: "organization",
      })),
    });
  }
  // Hidden when empty: no "Customers" header over nothing.
  if (input.customers && input.customers.length > 0) {
    groups.push({
      id: "customers",
      label: "Customers · as FDE",
      items: input.customers.map((customer) => ({
        value: customer.organizationId,
        name: customer.name,
        detail: customer.state === "invited" ? "Invited as FDE"
          : customer.computerCount === undefined ? "FDE" : `FDE · ${customer.computerCount} ${customer.computerCount === 1 ? "computer" : "computers"}`,
        kind: "customer",
      })),
    });
  }
  return {
    active,
    activeLabel: active?.name ?? "Personal",
    memberLabel: active ? memberCountLabel(active.memberCount) : "Your private workspace",
    admin: active?.role === "org:admin",
    value: active?.organizationId ?? PERSONAL_VALUE,
    groups,
  };
}
