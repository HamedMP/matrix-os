import type { HatchDraftPayload, RabbitLook, RabbitTemplateSummary } from "@matrix-os/contracts/rabbits";

/**
 * Server-owned rabbit templates (FR-24, 34.1): 18 developer templates in the
 * frame's groups plus 6 everyday ones. Versioned like recipe-catalog.ts.
 * Schedules start off; a client never supplies template content.
 */
interface Template extends RabbitTemplateSummary {
  purpose: string;
  traitChips: string[];
  skillAreas: string[];
  sliders: NonNullable<HatchDraftPayload["sliders"]>;
}

const LOOKS: Record<string, RabbitLook> = {
  engineer: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" },
  researcher: { colour: "gold", ears: "up", eyes: "round_glasses", accessory: "none" },
  writer: { colour: "lilac", ears: "up", eyes: "pill", accessory: "scarf" },
  security: { colour: "plum", ears: "up", eyes: "pill", accessory: "beanie" },
  ops: { colour: "leaf", ears: "up", eyes: "pill", accessory: "none" },
  support: { colour: "tangerine", ears: "up", eyes: "pill", accessory: "none" },
  analyst: { colour: "teal", ears: "up", eyes: "pill", accessory: "none" },
  designer: { colour: "coral", ears: "up", eyes: "pill", accessory: "beret" },
  assistant: { colour: "sage", ears: "lop", eyes: "round_glasses", accessory: "none" },
};
const CAREFUL = { careful_bold: 30, concise_thorough: 70, asks_does: 35, formal_casual: 60 };
const STEADY = { careful_bold: 45, concise_thorough: 50, asks_does: 50, formal_casual: 65 };

function template(t: Omit<Template, "version" | "sliders" | "look" | "technical"> & { lookKey: keyof typeof LOOKS; sliders?: Template["sliders"]; technical?: boolean }): Template {
  const { lookKey, sliders, technical, ...rest } = t;
  return { ...rest, version: 1, look: LOOKS[lookKey]!, sliders: sliders ?? STEADY, technical: technical ?? true };
}

export const RABBIT_TEMPLATES: readonly Template[] = [
  template({ templateId: "pr-reviewer", group: "coding", name: "PR Reviewer", description: "Reviews every PR, posts findings", trigger: "GitHub PR opened", icon: "git-pull-request",
    career: "Engineer", lookKey: "engineer", purpose: "Review every new pull request and post clear, actionable findings.", traitChips: ["Thorough", "Kind"], skillAreas: ["Code review"], sliders: CAREFUL }),
  template({ templateId: "ci-failure-triage", group: "coding", name: "CI Failure Triage", description: "Finds the cause of red CI, proposes a fix", trigger: "Check failed", icon: "git-pull-request",
    career: "Engineer", lookKey: "engineer", purpose: "When CI fails, find the cause and propose a fix.", traitChips: ["Curious"], skillAreas: ["CI", "Debugging"] }),
  template({ templateId: "bug-repro-fix", group: "coding", name: "Bug → Repro → Fix PR", description: "Reproduces a bug, opens a fix PR", trigger: "Issue labeled bug", icon: "bug",
    career: "Engineer", lookKey: "engineer", purpose: "Reproduce reported bugs and open a pull request that fixes them.", traitChips: ["Patient"], skillAreas: ["Debugging", "Frontend"] }),
  template({ templateId: "dependency-updates", group: "coding", name: "Dependency Updates", description: "Weekly safe upgrades with tests", trigger: "Weekly · off", icon: "package",
    career: "Ops", lookKey: "ops", purpose: "Every week, upgrade dependencies safely and prove it with tests.", traitChips: ["Tidy"], skillAreas: ["Dependencies"], sliders: CAREFUL }),
  template({ templateId: "issue-triage", group: "planning", name: "Issue / Linear Triage", description: "Labels, dedupes and assigns", trigger: "New issue", icon: "list-checks",
    career: "Analyst", lookKey: "analyst", purpose: "Label, dedupe and assign new issues.", traitChips: ["Tidy"], skillAreas: ["Triage"] }),
  template({ templateId: "daily-standup", group: "planning", name: "Daily Standup", description: "You and your agents, every morning", trigger: "Daily 09:00 · off", icon: "users",
    career: "Writer", lookKey: "writer", purpose: "Every morning, summarise what you and your agents did and what is next.", traitChips: ["Concise"], skillAreas: ["Writing"] }),
  template({ templateId: "unreviewed-agent-work", group: "planning", name: "Unreviewed Agent Work", description: "Finds agent work nobody checked", trigger: "Daily · off", icon: "eye",
    career: "Analyst", lookKey: "analyst", purpose: "Find agent work that nobody has reviewed and bring it to your attention.", traitChips: ["Watchful"], skillAreas: ["Code review"] }),
  template({ templateId: "agent-looper", group: "planning", name: "Agent Looper", description: "Keeps an agent iterating until done", trigger: "Manual", icon: "refresh-cw",
    career: "Engineer", lookKey: "engineer", purpose: "Keep an agent iterating on a task until it is done or needs you.", traitChips: ["Persistent"], skillAreas: ["Orchestration"] }),
  template({ templateId: "release-notes", group: "releases", name: "Release Notes", description: "Drafts notes from merged PRs", trigger: "Tag pushed", icon: "file-text",
    career: "Writer", lookKey: "writer", purpose: "Draft release notes from merged pull requests when a tag is pushed.", traitChips: ["Clear"], skillAreas: ["Writing"] }),
  template({ templateId: "deploy-watch", group: "releases", name: "Deploy Watch", description: "Watches a deploy, rolls back on errors", trigger: "Deploy started", icon: "activity",
    career: "Ops", lookKey: "ops", purpose: "Watch each deploy and ask to roll back when errors climb.", traitChips: ["Watchful"], skillAreas: ["Ops"], sliders: CAREFUL }),
  template({ templateId: "preview-smoke-tester", group: "releases", name: "Preview Smoke Tester", description: "Clicks through every preview", trigger: "Preview ready", icon: "globe",
    career: "Engineer", lookKey: "engineer", purpose: "Click through every preview deployment and report what breaks.", traitChips: ["Curious"], skillAreas: ["Testing"] }),
  template({ templateId: "error-spike-investigator", group: "support", name: "Error-Spike Investigator", description: "Explains spikes from Sentry or PostHog", trigger: "Error spike", icon: "triangle-alert",
    career: "Analyst", lookKey: "analyst", purpose: "When errors spike, explain the cause and who is affected.", traitChips: ["Calm"], skillAreas: ["Debugging"] }),
  template({ templateId: "replies-you-owe", group: "support", name: "Replies You Owe", description: "Lists threads waiting on you", trigger: "Daily 17:00 · off", icon: "mail",
    career: "Support", lookKey: "support", purpose: "Every afternoon, list the threads where someone is waiting on you.", traitChips: ["Kind"], skillAreas: ["Inbox"] }),
  template({ templateId: "docs-upkeep", group: "support", name: "Docs Upkeep", description: "Fixes docs that drift from code", trigger: "PR merged", icon: "book-open",
    career: "Writer", lookKey: "writer", purpose: "Keep the docs in step with the code after each merge.", traitChips: ["Tidy"], skillAreas: ["Writing"] }),
  template({ templateId: "security-audit", group: "ops", name: "Security Audit", description: "Scans deps and secrets weekly", trigger: "Weekly · off", icon: "shield",
    career: "Security", lookKey: "security", purpose: "Scan dependencies and secrets every week and report risks.", traitChips: ["Careful"], skillAreas: ["Security"], sliders: CAREFUL }),
  template({ templateId: "usage-cost-watchdog", group: "ops", name: "Usage & Cost Watchdog", description: "Alerts before limits and budgets", trigger: "Hourly · off", icon: "gauge",
    career: "Analyst", lookKey: "analyst", purpose: "Warn before usage limits and budgets run out.", traitChips: ["Watchful"], skillAreas: ["Costs"] }),
  template({ templateId: "repo-briefing", group: "ops", name: "Repo Briefing", description: "Morning summary of a repo", trigger: "Daily · off", icon: "folder",
    career: "Researcher", lookKey: "researcher", purpose: "Every morning, summarise what changed in a repository.", traitChips: ["Concise"], skillAreas: ["Research"] }),
  template({ templateId: "stack-research-digest", group: "ops", name: "Stack Research Digest", description: "News for your stack, weekly", trigger: "Weekly · off", icon: "search",
    career: "Researcher", lookKey: "researcher", purpose: "Every week, collect news that matters for your stack.", traitChips: ["Curious"], skillAreas: ["Research"] }),
  template({ templateId: "inbox-triage", group: "everyday", name: "Inbox triage", description: "Sorts your inbox and drafts replies", trigger: "New email", icon: "mail", technical: false,
    career: "Assistant", lookKey: "assistant", purpose: "Sort new email, flag what matters and draft replies for you to send.", traitChips: ["Kind"], skillAreas: ["Inbox"] }),
  template({ templateId: "daily-brief", group: "everyday", name: "Daily brief", description: "Your day on one page each morning", trigger: "Daily 08:00 · off", icon: "sun", technical: false,
    career: "Assistant", lookKey: "assistant", purpose: "Every morning, put your calendar, tasks and news on one page.", traitChips: ["Concise"], skillAreas: ["Planning"] }),
  template({ templateId: "invoice-matcher", group: "everyday", name: "Invoice matcher", description: "Matches invoices to payments", trigger: "Weekly · off", icon: "receipt", technical: false,
    career: "Analyst", lookKey: "analyst", purpose: "Match invoices to payments and flag anything missing.", traitChips: ["Careful"], skillAreas: ["Finance"], sliders: CAREFUL }),
  template({ templateId: "support-replies", group: "everyday", name: "Support replies", description: "Drafts answers to customer questions", trigger: "New message", icon: "message-circle", technical: false,
    career: "Support", lookKey: "support", purpose: "Draft friendly answers to customer questions for you to approve.", traitChips: ["Kind"], skillAreas: ["Support"] }),
  template({ templateId: "chores", group: "everyday", name: "Chores", description: "Keeps the household list moving", trigger: "Daily · off", icon: "list-checks", technical: false,
    career: "Assistant", lookKey: "assistant", purpose: "Keep the household chores list fair and up to date.", traitChips: ["Cheerful"], skillAreas: ["Planning"] }),
  template({ templateId: "birthdays", group: "everyday", name: "Birthdays", description: "Never miss a birthday again", trigger: "Daily · off", icon: "gift", technical: false,
    career: "Assistant", lookKey: "designer", purpose: "Remind you of birthdays ahead of time and suggest a message.", traitChips: ["Warm"], skillAreas: ["Planning"] }),
];

export function templateSummaries(): RabbitTemplateSummary[] {
  return RABBIT_TEMPLATES.map(({ purpose: _purpose, traitChips: _traits, skillAreas: _skills, sliders: _sliders, ...summary }) => summary);
}

/** The draft payload a template starts with. Autonomy stays at ask_risky; schedules start off. */
export function templatePayload(templateId: string): HatchDraftPayload | null {
  const found = RABBIT_TEMPLATES.find((entry) => entry.templateId === templateId);
  if (!found) return null;
  return { name: found.name, purpose: found.purpose, career: found.career, traitChips: found.traitChips, sliders: found.sliders,
    look: found.look, skillAreas: found.skillAreas, autonomy: "ask_risky" };
}
