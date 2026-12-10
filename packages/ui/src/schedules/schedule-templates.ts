import { ScheduleTemplateListSchema } from "@matrix-os/contracts/schedules";

/** Figma 3e.1 "Start from a template". Templates are product copy, the same for fixture and live clients. */
export function scheduleTemplates(timeZone: string) {
  const cron = (expr: string) => ({ kind: "cron" as const, expr, tz: timeZone });
  return ScheduleTemplateListSchema.parse({ items: [
    { id: "t-repo-audit", category: "Repo health", name: "Weekday repo audit", summary: "Audit deps, tests, and PRs weekdays.", prompt: "Check dependencies for security updates, run the test suite, and list risky open PRs.", trigger: cron("0 9 * * 1-5") },
    { id: "t-release", category: "Release prep", name: "Release readiness", summary: "Summarise release risk from merged PRs every Friday.", prompt: "Summarise release risk from this week's merged PRs.", trigger: cron("0 15 * * 5") },
    { id: "t-change-review", category: "Recurring review", name: "Daily change review", summary: "Review yesterday's commits and tests.", prompt: "Review yesterday's commits and test results.", trigger: cron("0 9 * * *") },
    { id: "t-brief", category: "Personal", name: "Morning brief", summary: "Calendar, inbox, weather at 07:30.", prompt: "Brief me on my calendar, inbox and the weather.", trigger: cron("30 7 * * *") },
  ] });
}
