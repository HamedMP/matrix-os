import type { BlackboardView } from "@matrix-os/contracts/blackboard";

/**
 * The Money example from spec 2797 → View spec → View, plus its `apps` list.
 * Spans are 6 + 6 + 12: the spec's 4 + 4 + 12 leaves a short first row, which its own grid rule refuses.
 */
export function moneyView(): BlackboardView {
  return {
    id: "view_01JF9M4T",
    kind: "app",
    name: "Money",
    apps: ["money"],
    state: { month: "2026-12" },
    sources: {
      spend: {
        op: "db.find",
        input: { app: "money", table: "expenses", where: { month: "{{state.month}}" } },
        live: true,
      },
      byCategory: {
        from: "spend",
        transform: [{ groupBy: "category", sum: "amount" }, { sort: "-amount" }, { limit: 6 }],
      },
    },
    root: {
      id: "n_root",
      type: "layout.grid",
      props: { columns: 12, gap: "md" },
      children: [
        {
          id: "n_total",
          type: "stat.trend",
          layout: { span: 6 },
          props: { label: "Spent in December", format: "currency:EUR" },
          bind: { value: "spend | sum:amount", series: "spend | bucket:day,date | sum:amount" },
        },
        {
          id: "n_cats",
          type: "chart.donut",
          layout: { span: 6 },
          props: { label: "category", value: "amount", format: "currency:EUR" },
          bind: { rows: "byCategory" },
        },
        {
          id: "n_rows",
          type: "table",
          layout: { span: 12 },
          props: {
            columns: [
              { field: "date", format: "date:MMM d" },
              { field: "merchant" },
              { field: "amount", format: "currency:EUR", align: "end" },
            ],
          },
          bind: { rows: "spend" },
          actions: {
            rowSelect: { op: "view.open", input: { view: "view_01JFA0EX", params: { id: "{{row.id}}" } } },
          },
        },
      ],
    },
  };
}
