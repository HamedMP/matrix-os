/** Figma 3e.1 "Start from a template": product copy, the same with or without data. */
export const TEMPLATES = [
  { category: "Repo health", name: "Weekday repo audit", summary: "Audit deps, tests, and PRs weekdays.", prompt: "Check dependencies for security updates, run the test suite, and list risky open PRs.", cron: "0 9 * * 1-5" },
  { category: "Release prep", name: "Release readiness", summary: "Summarise release risk from merged PRs every Friday.", prompt: "Summarise release risk from this week's merged PRs.", cron: "0 15 * * 5" },
  { category: "Recurring review", name: "Daily change review", summary: "Review yesterday's commits and tests.", prompt: "Review yesterday's commits and test results.", cron: "0 9 * * *" },
  { category: "Personal", name: "Morning brief", summary: "Calendar, inbox, weather at 07:30.", prompt: "Brief me on my calendar, inbox and the weather.", cron: "30 7 * * *" },
] as const;
