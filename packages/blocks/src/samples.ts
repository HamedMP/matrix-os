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
const week = [
  { id: "w1", title: "Standup", start: "2026-12-14T09:30:00Z", end: "2026-12-14T10:00:00Z" },
  { id: "w2", title: "Lunch with Ana", start: "2026-12-16T12:00:00Z", end: "2026-12-16T13:00:00Z" },
  { id: "w3", title: "Review", start: "2026-12-15T15:00:00Z", end: "2026-12-15T16:00:00Z" },
  { id: "w4", title: "Deep work", start: "2026-12-17T15:00:00Z", end: "2026-12-17T17:00:00Z" },
];
const apps = ["notes", "tasks", "money", "files", "habits", "inbox"].map((slug) => ({ slug, name: slug.slice(0, 1).toUpperCase() + slug.slice(1) }));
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
  progress: { props: {}, data: { rows: [{ id: "g", label: "Groceries budget", value: 324, max: 450 }, { id: "r", label: "Reading goal", value: 9, max: 20 }, { id: "c", label: "AI credit used", value: 3.6, max: 20 }] } },
  "list.rich": {
    props: { primary: "name", secondary: "summary", meta: "at", metaFormat: "ago" },
    data: { rows: [{ id: "a", name: "Ana", summary: "sent the demo script", at: "2026-12-15T10:51:00Z" }, { id: "l", name: "Leo", summary: "asked about Friday", at: "2026-12-15T10:00:00Z" }] },
  },
  timeline: { props: {}, data: { rows: [{ id: "s", title: "Standup", at: "2026-12-15T09:30:00Z" }, { id: "p", title: "Builder opens a pull request", at: "2026-12-15T11:00:00Z" }, { id: "r", title: "Review the import feature", at: "2026-12-15T14:30:00Z" }] } },
  "calendar.week": { props: { days: 5 }, data: { events: week, anchor: "2026-12-15" } },
  "calendar.month": { props: {}, data: { events: week.map((event) => ({ id: event.id, title: event.title, date: event.start })), anchor: "2026-12-15" } },
  board: {
    props: { column: "status", subtitle: "owner", columns: [{ value: "todo", label: "To do" }, { value: "doing", label: "Doing" }, { value: "done", label: "Done" }] },
    data: { rows: [{ id: "1", title: "Import from a link", owner: "Builder", status: "todo" }, { id: "2", title: "Recipe search", owner: "Builder", status: "doing" }, { id: "3", title: "Shopping list", owner: "Reviewer", status: "done" }] },
  },
  gallery: { props: { caption: "minutes", captionFormat: "number" }, data: { rows: [{ id: "1", title: "Lemon pasta", minutes: 20 }, { id: "2", title: "Miso soup", minutes: 15 }, { id: "3", title: "Shakshuka", minutes: 35 }] } },
  note: { props: { label: "note" }, data: { text: "Ship the import button before Friday. Ask @Ana about the demo.", tags: ["work", "this week"] } },
  "chart.stacked": {
    props: { label: "Agent time by project", x: "day", series: "project", y: "hours" },
    data: { rows: [{ day: "Mon", project: "Recipe box", hours: 3 }, { day: "Mon", project: "Matrix OS", hours: 1 }, { day: "Tue", project: "Recipe box", hours: 4 }, { day: "Tue", project: "Personal", hours: 1 }, { day: "Wed", project: "Matrix OS", hours: 2 }] },
  },
  "chart.funnel": { props: { label: "stage", value: "people", format: "number", title: "From visit to published" }, data: { rows: [{ stage: "Visited", people: 1942 }, { stage: "Opened an app", people: 812 }, { stage: "Built something", people: 296 }, { stage: "Published", people: 88 }] } },
  "chart.heatmap": { props: { label: "Days you shipped something" }, data: { rows: days.map((day, index) => ({ date: day.date, value: index % 3 === 0 ? 0 : day.value })) } },
  "chart.ring": { props: { title: "This week" }, data: { rows: [{ id: "b", label: "budget", value: 324, max: 450 }, { id: "r", label: "reading", value: 9, max: 20 }, { id: "u", label: "runs", value: 9, max: 10 }] } },
  "chart.bullet": { props: { format: "currency:EUR", title: "Against target" }, data: { rows: [{ id: "g", label: "Groceries", value: 412, target: 450 }, { id: "e", label: "Eating out", value: 188, target: 150 }] } },
  "chart.scatter": { props: { label: "Time spent vs tasks closed", x: "hours", y: "tasks" }, data: { rows: [{ id: "1", hours: 2, tasks: 3 }, { id: "2", hours: 4, tasks: 5 }, { id: "3", hours: 6, tasks: 9 }, { id: "4", hours: 3, tasks: 7 }] } },
  "chart.number": { props: { label: "Spent in December", format: "currency:EUR" }, data: { value: 1284 } },
  color: { props: { label: "Space colour", selected: "c1" }, data: {} },
  stepper: { props: { label: "Servings", min: 1, max: 12 }, data: { value: 2 } },
  "input.area": { props: { label: "Note", placeholder: "Anything to remember" }, data: {} },
  search: { props: { label: "Search recipes" }, data: {} },
  slider: { props: { label: "Budget", min: 0, max: 1000, step: 10, format: "currency:EUR" }, data: { value: 450 } },
  date: { props: { label: "Due" }, data: { value: "2026-12-15" } },
  "app.shelf": { props: {}, data: { apps: apps.slice(0, 4) } },
  "app.grid": { props: {}, data: { apps } },
  "nav.tabs": { props: { label: "Money", options: [{ value: "overview", label: "Overview" }, { value: "expenses", label: "Expenses" }, { value: "budgets", label: "Budgets" }] }, data: {} },
  "nav.segmented": { props: { label: "Period", options: [{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }], selected: "week" }, data: {} },
  "nav.spaces": { props: {}, data: { spaces: [{ id: "home", name: "Home", color: "c1" }, { id: "recipes", name: "Recipe box", color: "c3" }, { id: "matrix", name: "Matrix OS", color: "c4" }], current: "home" } },
  "command.palette": { props: {}, data: { items: [{ id: "money", group: "apps", title: "Money", meta: "open" }, { id: "chat1", group: "chats", title: "Monthly budget ideas" }] } },
  toast: { props: { message: "Moved your agents to the left", action: "Undo" }, data: {} },
  "notification.list": { props: {}, data: { rows: [{ id: "1", title: "Reviewer wants to merge feat-import", source: "Chats", at: "2026-12-15T10:00:00Z", unread: true }, { id: "2", title: "Money was published", source: "Sites", at: "2026-12-14T10:00:00Z" }] } },
  terminal: { props: { title: "recipe-box" }, data: { output: "~/recipe-box $ pnpm test\n✓ parse-recipe (3)\n✓ import-form (5)\n\nTests  8 passed\n" } },
  code: { props: {}, data: { path: "lib/parse-recipe.ts", code: "export function parseRecipe(html: string) {\n  const doc = read(html);\n  return { title: doc.find(\"h1\") };\n}" } },
  diff: { props: {}, data: { diff: "--- a/app/import/page.tsx\n+++ b/app/import/page.tsx\n@@ -14,4 +14,5 @@\n <form onSubmit={save}>\n-  <input name=\"title\" />\n+  <input name=\"link\" />\n+  <button onClick={fill}>Import</button>\n </form>" } },
  "files.tree": { props: {}, data: { tree: { name: "recipe-box", children: [{ name: "app", children: [{ name: "page.tsx", status: "changed" }] }, { name: "lib", children: [{ name: "parse-recipe.ts", status: "new" }] }, { name: "matrix.json" }] } } },
  "worktree.list": { props: {}, data: { rows: [{ id: "w1", name: "feat-import", summary: "Builder · 3 commits", added: 84, removed: 12 }, { id: "w2", name: "main", summary: "up to date" }] } },
  preview: { props: {}, data: { page: { url: "https://money.matrix.page", status: "published" } } },
  "integration.card": { props: {}, data: { integration: { id: "gmail", name: "Gmail", summary: "read and draft", connected: false } } },
  "usage.meter": { props: { label: "AI credit this month", format: "currency:EUR" }, data: { used: 8.4, limit: 20, parts: [{ label: "building", value: 5 }, { label: "chats", value: 2.4 }, { label: "bots", value: 1 }] } },
  "agent.board": { props: {}, data: { agents: [{ id: "b", name: "Builder", status: "working" }, { id: "r", name: "Reviewer", status: "needs-you" }, { id: "s", name: "Scout", status: "working" }, { id: "p", name: "Planner", status: "idle" }] } },
  "agent.status": { props: {}, data: { status: "working", activity: "recipe search" } },
  "bot.card": { props: {}, data: { bot: { id: "brief", name: "Morning brief", schedule: "weekdays at 07:30", destination: "to Chats", enabled: true, tools: ["calendar", "tasks", "agents", "weather"], summary: "Standup at 09:30, two tasks due, Reviewer is waiting on you." } } },
  "routine.card": { props: {}, data: { routine: { name: "Weekly review", schedule: "every Mon 09:00", days: ["mon"], next: "2026-12-22T09:00:00Z", runs: 6 } } },
  "avatar.stack": { props: { label: "editing now" }, data: { people: [{ name: "Ana" }, { name: "Leo" }, { name: "Mira" }, { name: "Sam" }, { name: "Kai" }] } },
});
