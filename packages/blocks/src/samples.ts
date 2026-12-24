/**
 * Sample props and data for every built-in block, shared by the block tests
 * and the gallery page. Fixture data only: views never contain it.
 */
interface BlockSample {
  props: Record<string, unknown>;
  data: Record<string, unknown>;
}

const days = [4, 9, 6, 12, 8, 15, 11, 14, 10, 18].map((value, index) => ({ date: `2026-12-${String(index + 1).padStart(2, "0")}`, value }));
const spend = [
  { id: "e1", date: "2026-12-01", merchant: "Cafe", category: "Food", amount: 4 },
  { id: "e2", date: "2026-12-02", merchant: "Market", category: "Food", amount: 31 },
  { id: "e3", date: "2026-12-02", merchant: "Hardware", category: "Home", amount: 54 },
  { id: "e4", date: "2026-12-03", merchant: "Train", category: "Travel", amount: 18 },
];
const byCategory = [
  { category: "Home", amount: 54 },
  { category: "Food", amount: 35 },
  { category: "Travel", amount: 18 },
];

export const BLOCK_SAMPLES: Readonly<Record<string, BlockSample>> = Object.freeze({
  "layout.stack": { props: {}, data: {} },
  "layout.grid": { props: {}, data: {} },
  "layout.split": { props: {}, data: {} },
  "layout.tabs": { props: { tabs: [{ label: "Overview" }, { label: "History" }] }, data: {} },
  "layout.page": { props: { title: "Money", subtitle: "December" }, data: {} },
  stat: { props: { label: "Revenue", format: "currency:EUR" }, data: { value: 1280 } },
  "stat.trend": { props: { label: "Spent", format: "currency:EUR" }, data: { value: 107, series: days } },
  list: { props: { primary: "title", secondary: "subtitle" }, data: { rows: [{ id: "a", title: "Ship blocks", subtitle: "Today" }, { id: "b", title: "Review themes", subtitle: "Tomorrow" }] } },
  table: {
    props: { columns: [{ field: "merchant", label: "Merchant" }, { field: "amount", label: "Amount", format: "currency:EUR", align: "end" }] },
    data: { rows: spend.map((row) => ({ ...row, id: row.id === "e1" ? "a" : row.id })) },
  },
  feed: { props: { title: "title", body: "body", time: "at" }, data: { rows: [{ id: "a", title: "Deploy finished", body: "All checks passed", at: "2026-12-03T10:00:00Z" }] } },
  keyvalue: { props: { fields: [{ field: "plan", label: "Plan" }, { field: "seats", label: "Seats" }] }, data: { record: { plan: "Pro", seats: 3 } } },
  empty: { props: { title: "No notes yet", body: "Say what you want to keep here." }, data: {} },
  skeleton: { props: { lines: 3 }, data: {} },
  text: { props: { text: "Today", variant: "body" }, data: { text: "Hello" } },
  badge: { props: {}, data: { status: "needs-you" } },
  "chart.line": { props: { label: "Spend by day" }, data: { rows: days } },
  "chart.area": { props: { label: "Total spend" }, data: { rows: days } },
  "chart.bar": { props: { label: "Last five days" }, data: { rows: days.slice(0, 5) } },
  "chart.donut": { props: { label: "category", value: "amount", title: "By category", format: "currency:EUR" }, data: { rows: byCategory } },
  "chart.rank": { props: { label: "category", value: "amount", title: "Top categories", format: "currency:EUR" }, data: { rows: byCategory } },
  "chart.spark": { props: { label: "Trend" }, data: { rows: days } },
  "chat.message": { props: {}, data: { message: { role: "assistant", author: "Matrix", text: "Your week is clear after Thursday." } } },
  "chat.thread": { props: {}, data: { messages: [{ id: "1", role: "user", text: "What is left today?" }, { id: "2", role: "assistant", author: "Matrix", text: "Two reviews and the deploy." }] } },
  "chat.suggestions": { props: {}, data: { suggestions: [{ text: "Track my spending" }, { text: "Plan my week" }, { text: "Watch my agents" }] } },
  "agent.card": { props: {}, data: { agent: { name: "Reviewer", status: "needs-you", provider: "Claude", computer: "Main", task: "Waiting for your approval" } } },
  "app.tile": { props: {}, data: { app: { slug: "notes", name: "Notes" } } },
  button: { props: { label: "New note" }, data: {} },
  chip: { props: { label: "Food", selected: true }, data: {} },
  "input.text": { props: { label: "Search notes" }, data: {} },
  form: { props: { fields: [{ name: "merchant", label: "Merchant", required: true }, { name: "amount", label: "Amount", kind: "number" }], submitLabel: "Add" }, data: {} },
});
