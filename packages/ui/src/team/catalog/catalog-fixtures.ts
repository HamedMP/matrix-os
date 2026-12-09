export interface OrgAppPreview {
  id: string;
  name: string;
  group: "Finance" | "Ops";
  owner: string;
  audience: string;
  release: string;
  role: "Admin" | "Editor" | "Member" | "Viewer" | null;
}

export const orgApps: OrgAppPreview[] = [
  { id: "expense", name: "Expense approvals", group: "Finance", owner: "Finance team", audience: "48 people", release: "v1.3 published", role: "Admin" },
  { id: "budget", name: "Budget planner", group: "Finance", owner: "Finance team", audience: "Finance only", release: "v2.1 published", role: null },
  { id: "supplier", name: "Supplier directory", group: "Ops", owner: "Ops team", audience: "22 people", release: "v2.0 published", role: "Editor" },
  { id: "bookings", name: "Office bookings", group: "Ops", owner: "Ops team", audience: "Everyone", release: "v1.1 published", role: "Member" },
  { id: "onboarding", name: "Onboarding checklist", group: "Ops", owner: "People team", audience: "Everyone", release: "v0.9 draft", role: "Viewer" },
];
