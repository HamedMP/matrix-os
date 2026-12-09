import {
  SimpleAutomationListSchema, SimpleHomeSchema, SimpleModeConflictError, SimpleNavCountsSchema, SimpleOrgSchema, SimpleResultSchema,
  type SimpleAutomation, type SimpleModeClient,
} from "@matrix-os/contracts/simple-mode";

/**
 * swarm-stub: Simple mode producers (WS-4 approvals, WS-6 automations and runs) via SDK operations.
 * Until they land, the dev build serves the Figma 52 content (31.1, 31.2, 31.4) from this fixture.
 * It validates through the same schemas the real client will, so the pages can't drift from them.
 */
export function createFixtureSimpleModeClient(): SimpleModeClient {
  const automations = new Map<string, SimpleAutomation>(SimpleAutomationListSchema.parse({
    items: [
      { id: "weekly-sales", name: "Weekly sales summary to #sales", trigger: "Every Monday at 09:30", runs: 52, savedMinutesPerWeek: 180, enabled: true, revision: 1 },
      { id: "invoice-check", name: "Check invoices against purchase orders", trigger: "When an invoice arrives by email", runs: 310, savedMinutesPerWeek: 360, enabled: true, revision: 1 },
      { id: "refunds-under-50", name: "Answer refund requests under $50", trigger: "When a refund email arrives · asks you over $50", runs: 128, savedMinutesPerWeek: 240, enabled: true, revision: 1 },
      { id: "chase-unpaid", name: "Chase unpaid invoices", trigger: "Every Friday · drafts for your OK", runs: 12, savedMinutesPerWeek: 60, enabled: false, revision: 1 },
    ],
  }).items.map((item) => [item.id, item]));
  return {
    async org() { return SimpleOrgSchema.parse({ name: "Acme Studio", initials: "AS", team: "Operations", person: "Priya Shah" }); },
    async counts() { return SimpleNavCountsSchema.parse({ approvals: 3, tasks: 0 }); },
    async home() {
      return SimpleHomeSchema.parse({
        firstName: "Priya", needApproval: 3, doneYesterday: 14,
        suggestions: ["Summarize last week’s refunds", "Chase unpaid invoices over 30 days", "Draft the Monday ops update"],
        needsYourOk: [
          { id: "refund-8812", kind: "payment", title: "Refund $42 to a customer", detail: "Order #8812 · damaged item" },
          { id: "supplier-reminder", kind: "message", title: "Send supplier reminder", detail: "Northwind · 2 invoices overdue" },
        ],
        running: [
          { id: "invoice-check-run", kind: "sync", title: "Invoice check", detail: "12 of 30 invoices matched", state: "running" },
          { id: "weekly-sales-run", kind: "report", title: "Weekly sales summary", detail: "Ready at 09:30", state: "scheduled" },
        ],
        doneToday: [
          { id: "refund-emails", kind: "check", title: "Answered 9 refund emails", savedMinutes: 90 },
          { id: "filed-invoices", kind: "check", title: "Filed 18 invoices", savedMinutes: 120 },
        ],
      });
    },
    async automations() { return SimpleAutomationListSchema.parse({ items: [...automations.values()] }); },
    async setAutomationEnabled(id, body) {
      const current = automations.get(id);
      if (!current) throw new Error("not_found");
      if (current.revision !== body.baseRevision) throw new SimpleModeConflictError(current);
      const next = { ...current, enabled: body.enabled, revision: current.revision + 1 };
      automations.set(id, next);
      return next;
    },
    async result(id) {
      return SimpleResultSchema.parse({
        id, title: "Weekly sales summary", status: "done",
        summary: "Sales were $81k, up 12% on last week. Friday was the best day after the newsletter. Two large orders are waiting for stock.",
        chart: { unit: "currency", points: [{ label: "Mon", value: 12000 }, { label: "Tue", value: 15000 }, { label: "Wed", value: 11000 }, { label: "Thu", value: 19000 }, { label: "Fri", value: 24000 }] },
        sources: [{ name: "CRM deals", detail: "214 rows", kind: "crm" }, { name: "Payments", detail: "1,102 rows", kind: "payments" }, { name: "Targets sheet", detail: "", kind: "sheet" }],
      });
    },
  };
}
