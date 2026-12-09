/**
 * The v1 Academy track catalog (spec 2796 §7). Content ships with the host bundle and the platform (for
 * assignment titles); progress lives in the owner's Postgres. Every check is a file rule evaluated inside the exercise worktree, so a check never runs
 * code the lesson did not write and never reads outside the worktree.
 */
export type CheckRule =
  | { kind: "file_exists"; path: string }
  | { kind: "file_contains"; path: string; text: string }
  | { kind: "file_lacks"; path: string; text: string };

export interface CatalogCheck { label: string; rule: CheckRule }

export interface CatalogLesson {
  id: string;
  title: string;
  mins: number;
  summary: string;
  body: string;
  keyIdea: string | null;
  task: string;
  points: number;
  hints: string[];
  checks: CatalogCheck[];
  tutorNote: string | null;
}

export interface CatalogTrack {
  id: string;
  version: number;
  title: string;
  blurb: string;
  roles: string[];
  estimate: string;
  meta: string | null;
  starter: boolean;
  lessons: CatalogLesson[];
}

const settings = ".claude/settings.json";
const brief = "BRIEF.md";

function lesson(trackId: string, n: number, data: Omit<CatalogLesson, "id" | "points"> & { points?: number }): CatalogLesson {
  return { id: `${trackId}-l${n}`, points: 20, ...data };
}

export const ACADEMY_CATALOG: readonly CatalogTrack[] = [
  {
    id: "prompting-foundations", version: 1, title: "Prompting foundations", blurb: "Briefs, context and checking answers.", roles: [],
    estimate: "~1.5 h", meta: "no code needed", starter: true,
    lessons: [
      lesson("prompting-foundations", 1, {
        title: "Write a clear brief", mins: 8, summary: "a one-page brief", body: "Say the goal, the limits and how you will check the answer.",
        keyIdea: "Goal, limits, check.", task: "Write BRIEF.md with Goal, Limits and Check sections.", hints: ["Three headings are enough."],
        checks: [{ label: "Goal written", rule: { kind: "file_contains", path: brief, text: "Goal" } }, { label: "Check written", rule: { kind: "file_contains", path: brief, text: "Check" } }],
        tutorNote: null,
      }),
      lesson("prompting-foundations", 2, {
        title: "Give the right context", mins: 10, summary: "context file", body: "Point the agent at the files that matter.", keyIdea: "Less, but the right files.",
        task: "Add a Context section to BRIEF.md that lists files.", hints: [], checks: [{ label: "Context listed", rule: { kind: "file_contains", path: brief, text: "Context" } }], tutorNote: null,
      }),
      lesson("prompting-foundations", 3, {
        title: "Check the answer", mins: 10, summary: "verify a claim", body: "Ask for sources, then check one.", keyIdea: "Trust, then verify.",
        task: "Write CHECKED.md naming one claim you verified.", hints: [], checks: [{ label: "Claim checked", rule: { kind: "file_exists", path: "CHECKED.md" } }], tutorNote: null,
      }),
      lesson("prompting-foundations", 4, {
        title: "Iterate in small steps", mins: 12, summary: "two rounds", body: "Small asks, quick checks.", keyIdea: null,
        task: "Add a Next step section to BRIEF.md.", hints: [], checks: [{ label: "Next step written", rule: { kind: "file_contains", path: brief, text: "Next step" } }], tutorNote: null,
      }),
    ],
  },
  {
    id: "agentic-coding", version: 1, title: "Agentic coding", blurb: "Plan mode, subagents, tests on your repo.", roles: ["Engineers"],
    estimate: "~3 h", meta: "rabbit tutor", starter: false,
    lessons: [
      lesson("agentic-coding", 1, {
        title: "Write clear briefs", mins: 7, summary: "brief an agent in your repo", body: "Brief the agent like a new teammate.", keyIdea: "Goal, limits, check.",
        task: "Write BRIEF.md for a small fix.", hints: [], checks: [{ label: "Brief written", rule: { kind: "file_contains", path: brief, text: "Goal" } }], tutorNote: null,
      }),
      lesson("agentic-coding", 2, {
        title: "Plan mode before code", mins: 9, summary: "plan, then build", body: "Ask for a plan, review it, then build.", keyIdea: "Review the plan, not the diff.",
        task: "Save the agent's plan as PLAN.md.", hints: [], checks: [{ label: "Plan saved", rule: { kind: "file_exists", path: "PLAN.md" } }], tutorNote: null,
      }),
      lesson("agentic-coding", 3, {
        title: "Set agent boundaries", mins: 8, summary: "exercise in your repo", body: "Define which tools run, ask, or stay blocked.",
        keyIdea: "Allow safe commands (tests). Deny irreversible ones (push).", task: "Allow pnpm test, block git push, verify block.",
        hints: ["Profiles live in .claude/settings.json.", "Deny rules beat allow rules."],
        checks: [
          { label: "Tests run without prompt", rule: { kind: "file_contains", path: settings, text: "test" } },
          { label: "git push blocked by profile", rule: { kind: "file_contains", path: settings, text: "git push" } },
          { label: "Saved in worktree only", rule: { kind: "file_exists", path: settings } },
        ],
        tutorNote: "Fewer prompts from now on. Keep it in your real checkout?",
      }),
      lesson("agentic-coding", 4, {
        title: "Split with subagents", mins: 12, summary: "2+ subagents, tests pass", body: "Hand independent parts to helpers.", keyIdea: "Split by file, not by step.",
        task: "Record the split in SPLIT.md.", hints: [], checks: [{ label: "Split recorded", rule: { kind: "file_exists", path: "SPLIT.md" } }], tutorNote: null,
      }),
      lesson("agentic-coding", 5, {
        title: "Tests first, then \"done\"", mins: 10, summary: "tests gate done", body: "Done means the tests pass.", keyIdea: null,
        task: "Add a Done when section to BRIEF.md.", hints: [], checks: [{ label: "Done rule written", rule: { kind: "file_contains", path: brief, text: "Done when" } }], tutorNote: null,
      }),
      lesson("agentic-coding", 6, {
        title: "Capstone: real fix", mins: 30, summary: "reviewed by your rabbit", body: "Ship one real fix end to end.", keyIdea: null,
        task: "Write CAPSTONE.md with the fix and how you checked it.", hints: [], checks: [{ label: "Capstone written", rule: { kind: "file_exists", path: "CAPSTONE.md" } }], tutorNote: null,
      }),
    ],
  },
  {
    id: "connect-tools", version: 1, title: "Connect tools (MCP)", blurb: "Connect issues, docs, and data safely.", roles: ["Engineers", "Ops"],
    estimate: "~2 h", meta: null, starter: false,
    lessons: [
      lesson("connect-tools", 1, {
        title: "Your first MCP server", mins: 10, summary: "one tool connected", body: "Connect one read-only tool.", keyIdea: "Start read-only.",
        task: "Add one server to .mcp.json.", hints: [], checks: [{ label: "Server added", rule: { kind: "file_contains", path: ".mcp.json", text: "mcpServers" } }], tutorNote: null,
      }),
      lesson("connect-tools", 2, {
        title: "Scope what tools may do", mins: 10, summary: "least privilege", body: "Give each tool only what it needs.", keyIdea: null,
        task: "Deny write tools in .claude/settings.json.", hints: [], checks: [{ label: "Write tools denied", rule: { kind: "file_contains", path: settings, text: "deny" } }], tutorNote: null,
      }),
      lesson("connect-tools", 3, {
        title: "Keep secrets out", mins: 8, summary: "no keys in files", body: "Tokens go in the environment, not in config.", keyIdea: null,
        task: "Use an env reference in .mcp.json.", hints: [], checks: [{ label: "No inline key", rule: { kind: "file_lacks", path: ".mcp.json", text: "sk-" } }], tutorNote: null,
      }),
      lesson("connect-tools", 4, {
        title: "Use a tool in a task", mins: 15, summary: "tool in the loop", body: "Let the agent fetch what it needs.", keyIdea: null,
        task: "Record what the tool fetched in TOOL.md.", hints: [], checks: [{ label: "Tool used", rule: { kind: "file_exists", path: "TOOL.md" } }], tutorNote: null,
      }),
    ],
  },
];

export function findTrack(trackId: string): CatalogTrack | null {
  return ACADEMY_CATALOG.find((track) => track.id === trackId) ?? null;
}

export function findLesson(lessonId: string): { track: CatalogTrack; lesson: CatalogLesson; index: number } | null {
  for (const track of ACADEMY_CATALOG) {
    const index = track.lessons.findIndex((entry) => entry.id === lessonId);
    if (index >= 0) return { track, lesson: track.lessons[index]!, index };
  }
  return null;
}
