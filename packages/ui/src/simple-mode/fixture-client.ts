import { SimpleHomeSchema, SimpleNavCountsSchema, SimpleOrgSchema, SimpleResultSchema, type SimpleModeClient } from "@matrix-os/contracts/simple-mode";

/**
 * swarm-stub: Simple mode producers (WS-4 approvals and inbox, run results) via SDK operations.
 * Until they land, the dev build serves the Figma 52 content (31.1 Home, 31.4 A result) from here,
 * validated through the same schemas the real client will use. Automations (31.2) come from the
 * shared schedule fixture: `createFixtureScheduleClient("simple")`.
 */
export function createFixtureSimpleModeClient(): SimpleModeClient {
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
