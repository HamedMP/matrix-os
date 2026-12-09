import type { TicketSource, Worker } from "./factory-fixtures.js";
export interface TriggerFixture {
  id: string;
  source: TicketSource | "Email" | "Schedule";
  name: string;
  context: string;
  agent: "claude" | "codex";
  computer: Worker | "Main computer";
  today: number;
  enabled: boolean;
}
export const triggers: readonly TriggerFixture[] = [
  { id: "linear", source: "Linear", name: "Assigned to Matrix in Linear", context: "Project matrix-os · runs in the Factory", agent: "claude", computer: "cloud worker", today: 12, enabled: true },
  { id: "jira", source: "Jira", name: "Assignee “Matrix agent” in Jira", context: "OPS board · ops runbooks", agent: "codex", computer: "cloud worker", today: 3, enabled: true },
  { id: "github", source: "GitHub", name: "Label agent:fix on GitHub issues", context: "hamedmp/matrix-os", agent: "claude", computer: "cloud worker", today: 5, enabled: true },
  { id: "slack", source: "Slack", name: "@matrix in #eng-help", context: "Unbound channel · org agent computer", agent: "claude", computer: "cloud worker", today: 9, enabled: true },
  { id: "email", source: "Email", name: "Email to tasks@finna.ai", context: "Triage, then file or answer", agent: "claude", computer: "Main computer", today: 4, enabled: true },
  { id: "schedule", source: "Schedule", name: "Weekdays at 09:00", context: "Dependency updates for matrix-os", agent: "codex", computer: "Main computer", today: 1, enabled: false },
];
