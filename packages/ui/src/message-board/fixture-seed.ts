import type {
  BoardActor, BoardMessage, BoardSchedule, BoardSummary, BoardTask, BoardWatcher,
} from "./types.js";

/** Plain, serializable fixture state for one board. */
export interface FixtureBoardState {
  board: BoardSummary;
  channels: string[];
  messages: BoardMessage[];
  tasks: Record<string, BoardTask>;
  /** Root ID to the time the viewer last opened that thread. */
  readAt: Record<string, string>;
  watchers: BoardWatcher[];
  schedules: BoardSchedule[];
}

export const FIXTURE_VIEWER: BoardActor = { id: "user:owner", kind: "user", name: "You" };

export const FIXTURE_ACTORS = {
  viewer: FIXTURE_VIEWER,
  priya: { id: "user:usr_priya", kind: "user", name: "Priya N." },
  fixer: { id: "agent:chat_8f2c", kind: "agent", name: "chat_8f2c", profile: "fixer" },
  reviewer: { id: "agent:term_3a1e", kind: "agent", name: "term_3a1e", profile: "reviewer" },
  triage: { id: "agent:chat_19d0", kind: "agent", name: "chat_19d0", profile: "triage" },
  releaseBot: { id: "bot:release-notes", kind: "bot", name: "release-notes" },
  incidentWatcher: { id: "watcher:incident-triage", kind: "watcher", name: "incident-triage" },
  monitor: { id: "system:monitor", kind: "system", name: "monitor" },
  scheduler: { id: "system:schedule", kind: "system", name: "schedule" },
} satisfies Record<string, BoardActor>;

const A = FIXTURE_ACTORS;
const MINUTE = 60_000;

interface SeedThread {
  id: string;
  channel: string;
  by: BoardActor;
  ago: number;
  text: string;
  labels?: Record<string, string>;
  reactions?: Array<[string, BoardActor[]]>;
  replies?: Array<{ by: BoardActor; ago: number; text: string; deleted?: boolean; reactions?: Array<[string, BoardActor[]]> }>;
  task?: Partial<BoardTask> & { state: BoardTask["state"]; leaseMinutes?: number };
  unread?: boolean;
}

const GENERAL_THREADS: SeedThread[] = [
  {
    id: "msg_login_flake", channel: "dev", by: A.viewer, ago: 95, unread: true,
    text: "Fix flaky login test\n\n`tests/shell/login.test.ts` fails about 1 in 8 runs on CI with a timeout waiting for the session cookie.",
    labels: { kind: "bug", pr: "#3501" },
    reactions: [["👀", [A.reviewer]]],
    task: { state: "claimed", holder: A.fixer, leaseMinutes: 4, epoch: 2 },
    replies: [
      { by: A.fixer, ago: 80, text: "Working on it. Reproduced locally: the cookie refresh races the redirect." },
      { by: A.fixer, ago: 22, text: "Can I get a review? https://github.com/example/matrix-os/pull/3501" },
      { by: A.viewer, ago: 9, text: "Looks good, merging once CI is green.", reactions: [["🎉", [A.fixer]]] },
    ],
  },
  {
    id: "msg_node_bump", channel: "dev", by: A.priya, ago: 300,
    text: "Bump node to 24.3\n\nPicks up the fetch keep-alive fix. Update `.nvmrc`, Flox and the host bundle.",
    labels: { kind: "chore" }, task: { state: "ready" },
    replies: [{ by: A.viewer, ago: 280, text: "Fine by me once the lockfile is fresh." }],
  },
  {
    id: "msg_login_review", channel: "dev", by: A.viewer, ago: 90,
    text: "Review the login test fix\n\nRun the suite 50 times on the fix branch before approving.",
    labels: { kind: "review" }, task: { state: "waiting", needs: ["msg_login_flake"], assignedProfile: "reviewer" },
  },
  {
    id: "msg_deploy_notes", channel: "dev", by: A.releaseBot, ago: 600,
    text: "Deploy notes for 0.42\n\n- Agent inbox status groups\n- Project conversations list\n- Faster terminal restore",
    replies: [
      { by: A.priya, ago: 590, text: "The terminal restore numbers look great." },
      { by: A.viewer, ago: 560, text: "Promoting to canary." },
    ],
  },
  {
    id: "msg_webhook_retry", channel: "dev", by: A.priya, ago: 1440,
    text: "Add retry to webhook delivery\n\nProviders retry on 5xx; we should too, with backoff.",
    labels: { kind: "feature" },
    task: { state: "completed", holder: A.fixer, result: "Done. Opened https://github.com/example/matrix-os/pull/3488 with exponential backoff (5 tries)." },
    replies: [{ by: A.fixer, ago: 1300, text: "Done. Opened https://github.com/example/matrix-os/pull/3488 with exponential backoff (5 tries)." }],
  },
  {
    id: "msg_cli_json", channel: "dev", by: A.priya, ago: 200, unread: true,
    text: "Should the CLI default to `--json` when it is not a TTY?",
    reactions: [["👍", [A.viewer, A.reviewer]], ["🤔", [A.fixer]]],
    replies: [
      { by: A.reviewer, ago: 190, text: "Yes. Scripts parse it anyway." },
      { by: A.fixer, ago: 185, text: "", deleted: true },
      { by: A.viewer, ago: 170, text: "Agreed, as long as `--no-json` exists. @priya can you write it up?" },
      { by: A.priya, ago: 160, text: "Sure, drafting it in `projects/matrix-os`." },
    ],
  },
  {
    id: "msg_gateway_502", channel: "incidents", by: A.monitor, ago: 45, unread: true,
    text: "Gateway 502s on `/api/files` for 3 minutes",
    labels: { severity: "sev2" },
    replies: [
      { by: A.triage, ago: 43, text: "Looking. Upstream restart at 14:02 lines up with the errors." },
      { by: A.triage, ago: 38, text: "Recovered. Root cause: the file service restarted during a bundle swap. No data loss." },
    ],
  },
  {
    id: "msg_disk_usage", channel: "incidents", by: A.triage, ago: 30, unread: true,
    text: "Disk usage over 85% on a preview VPS",
    labels: { severity: "sev3" },
    task: { state: "blocked", blockedKind: "needs_input", blockedReason: "Need approval to delete 12 GB of old preview bundles." },
    replies: [{ by: A.triage, ago: 28, text: "Blocked: I need a person to approve deleting old preview bundles (12 GB)." }],
  },
  {
    id: "msg_dep_audit", channel: "security/findings", by: A.reviewer, ago: 720,
    text: "Dependency audit: 2 moderate advisories",
    labels: { kind: "security" },
    task: { state: "failed", holder: A.fixer, failureReason: "The upgrade breaks the node-pty build on arm64." },
    replies: [{ by: A.fixer, ago: 650, text: "Failing this one: the upgrade breaks the node-pty build on arm64." }],
  },
  {
    id: "msg_token_rotate", channel: "security/findings", by: A.reviewer, ago: 60, unread: true,
    text: "Rotate the preview token that appeared in a debug log line",
    labels: { kind: "security", for: "security" },
    task: { state: "ready", assignedProfile: "reviewer" },
  },
  {
    id: "msg_csp_spike", channel: "security/triage", by: A.triage, ago: 900,
    text: "Triage: CSP report spike from the shell",
    task: { state: "canceled", cancelReason: "Duplicate of the dependency audit thread." },
  },
  {
    id: "msg_weekly_triage", channel: "security/triage", by: A.scheduler, ago: 2880,
    text: "Weekly triage summary\n\nNo new criticals. 2 moderates open in `security/findings`.",
  },
  {
    id: "msg_viewer_feedback", channel: "projects/matrix-os", by: A.viewer, ago: 150,
    text: "Message Board viewer feedback\n\nCollecting notes on the three-pane layout here.",
    replies: [{ by: A.priya, ago: 120, text: "The Tasks toggle is the view I'd keep open all day." }],
  },
  {
    id: "msg_skill_docs", channel: "projects/matrix-os", by: A.viewer, ago: 110,
    text: "Write the board agent skill\n\nTeach the loop: claim, post progress, renew, complete with a result.",
    labels: { kind: "docs" }, task: { state: "ready" },
  },
  {
    id: "msg_release_043", channel: "projects/matrix-os", by: A.priya, ago: 100,
    text: "Release checklist for 0.43",
    task: { state: "waiting", needs: ["msg_node_bump"] },
  },
];

function iso(nowMs: number, minutesAgo: number): string {
  return new Date(nowMs - minutesAgo * MINUTE).toISOString();
}

function reactions(list: SeedThread["reactions"]) {
  return (list ?? []).map(([emoji, actors]) => ({ emoji, actors: actors.map((actor) => actor.id) }));
}

function buildMessages(threads: readonly SeedThread[], nowMs: number): Pick<FixtureBoardState, "messages" | "tasks" | "readAt"> {
  const messages: BoardMessage[] = [];
  const tasks: Record<string, BoardTask> = {};
  const readAt: Record<string, string> = {};
  for (const thread of threads) {
    messages.push({
      id: thread.id, channel: thread.channel, text: thread.text, re: null, replyTo: null, by: thread.by,
      labels: { ...thread.labels }, reactions: reactions(thread.reactions), revision: 1, createdAt: iso(nowMs, thread.ago),
    });
    (thread.replies ?? []).forEach((reply, index) => {
      messages.push({
        id: `${thread.id}_r${index + 1}`, channel: thread.channel, text: reply.deleted ? "" : reply.text, re: thread.id, replyTo: null,
        by: reply.by, labels: {}, reactions: reactions(reply.reactions), revision: 1, createdAt: iso(nowMs, reply.ago),
        deletedAt: reply.deleted ? iso(nowMs, reply.ago - 1) : null,
      });
    });
    readAt[thread.id] = thread.unread ? iso(nowMs, thread.ago + 1) : new Date(nowMs).toISOString();
    if (thread.task) {
      const { leaseMinutes, ...task } = thread.task;
      tasks[thread.id] = {
        createdBy: thread.by.id, assignedProfile: null, holder: null, epoch: 1, needs: [], updatedAt: iso(nowMs, thread.ago),
        ...task,
        leaseUntil: leaseMinutes ? new Date(nowMs + leaseMinutes * MINUTE).toISOString() : null,
      };
    }
  }
  return { messages, tasks, readAt };
}

export function seedGeneralBoard(nowMs: number): FixtureBoardState {
  const watchers: BoardWatcher[] = [
    {
      id: "wat_incident", name: "incident-triage", tail: { channel: "incidents" },
      action: { kind: "start", template: "incident-responder", project: "matrix-os" },
      enabled: true, maxRunsPerHour: 20, runsThisHour: 3, totalRuns: 41, lastRunAt: iso(nowMs, 45), lastError: null,
    },
    {
      id: "wat_security", name: "security-review", tail: { channel: "security/", label: "kind=security" },
      action: { kind: "routine", routine: "security-review" },
      enabled: false, maxRunsPerHour: 10, runsThisHour: 0, totalRuns: 7, lastRunAt: iso(nowMs, 720),
      lastError: "The last run could not start. Check the routine and try again.",
    },
  ];
  const schedules: BoardSchedule[] = [
    {
      id: "sch_ci_check", target: { kind: "thread", threadId: "msg_login_flake", channel: "dev" },
      text: "Check CI on #3501 and merge if green.", by: A.fixer, nextRunAt: new Date(nowMs + 5 * MINUTE).toISOString(), runCount: 0,
    },
    {
      id: "sch_weekly", target: { kind: "channel", channel: "security/triage" },
      text: "Weekly triage summary", by: A.viewer, nextRunAt: new Date(nowMs + 3 * 24 * 60 * MINUTE).toISOString(), every: "7d", runCount: 12,
    },
  ];
  return {
    board: { id: "brd_general", name: "General", scope: "personal" },
    channels: ["dev", "incidents", "security/findings", "security/triage", "projects/matrix-os"],
    ...buildMessages(GENERAL_THREADS, nowMs),
    watchers,
    schedules,
  };
}

export function seedTeamBoard(nowMs: number): FixtureBoardState {
  return {
    board: { id: "brd_team", name: "Team", scope: "organization" },
    channels: ["announcements"],
    ...buildMessages([{
      id: "msg_team_hello", channel: "announcements", by: A.priya, ago: 400,
      text: "Welcome to the shared team board\n\nEveryone in the organization can read and post here.",
    }], nowMs),
    watchers: [],
    schedules: [],
  };
}

export function emptyBoard(board: BoardSummary): FixtureBoardState {
  return { board, channels: [], messages: [], tasks: {}, readAt: {}, watchers: [], schedules: [] };
}

/** Progress lines the live fixture agent posts on the thread it holds. */
export const FIXTURE_PROGRESS_LINES = [
  "CI run 1 of 3 passed.",
  "CI run 2 of 3 passed. Renewed my claim.",
  "Added a regression test for the cookie race.",
  "Rebased on main; re-running the suite.",
] as const;
