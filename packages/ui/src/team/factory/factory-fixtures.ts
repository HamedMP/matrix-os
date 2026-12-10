export type TicketSource = "Linear" | "GitHub" | "Jira" | "Slack";
export type Worker = "cloud worker" | "build-server" | "This computer";
type Lane = "Queue" | "Running" | "Verifying" | "Ready to merge";
interface Ticket {
  id: string;
  title: string;
  source: TicketSource;
  kind: string;
  worker: Worker;
  lane: Lane;
  queued?: boolean;
}

export const tickets: readonly Ticket[] = [
  { id: "ENG-812", title: "Add CSV export to reports", source: "Linear", kind: "feature", worker: "cloud worker", lane: "Running", queued: true },
  { id: "#4121", title: "Fix flaky reconnect test", source: "GitHub", kind: "bug", worker: "build-server", lane: "Running", queued: true },
  { id: "OPS-214", title: "Rotate staging certificates", source: "Jira", kind: "ops", worker: "cloud worker", lane: "Queue", queued: true },
  { id: "#eng-help", title: "“Can someone bump the Node version?”", source: "Slack", kind: "chore", worker: "This computer", lane: "Queue", queued: true },
  { id: "ENG-815", title: "Empty state for Schedules", source: "Linear", kind: "design", worker: "cloud worker", lane: "Queue", queued: true },
  { id: "#4130", title: "Upgrade Vitest to 4", source: "GitHub", kind: "deps", worker: "build-server", lane: "Queue", queued: true },
  { id: "ENG-818", title: "Paginate the members list", source: "Linear", kind: "feature", worker: "cloud worker", lane: "Queue", queued: true },
  { id: "ENG-804", title: "Restore the last project", source: "Linear", kind: "feature", worker: "cloud worker", lane: "Running" },
  { id: "#4106", title: "Update desktop shortcuts", source: "GitHub", kind: "bug", worker: "build-server", lane: "Running" },
  { id: "ENG-802", title: "Verify project invites", source: "Linear", kind: "feature", worker: "cloud worker", lane: "Verifying" },
  { id: "#4110", title: "Restore the selected tab", source: "GitHub", kind: "bug", worker: "build-server", lane: "Verifying" },
  { id: "OPS-202", title: "Check worker availability", source: "Jira", kind: "ops", worker: "cloud worker", lane: "Ready to merge" },
  { id: "ENG-797", title: "Improve empty state copy", source: "Linear", kind: "design", worker: "This computer", lane: "Ready to merge" },
  { id: "#4100", title: "Cache project icons", source: "GitHub", kind: "feature", worker: "cloud worker", lane: "Ready to merge" },
];

export const workerKind = { "cloud worker": "matrix", "build-server": "ssh", "This computer": "local" } as const;
