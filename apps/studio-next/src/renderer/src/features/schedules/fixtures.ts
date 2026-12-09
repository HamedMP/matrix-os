/**
 * DESIGN FIXTURE (dev builds only, `?fixture=figma`): Schedules 3e.2 `3045:7727`, Runs 3e.4 `3045:8842`
 * Never shown with live data.
 */
import type { ScheduleRow, RunRow } from "./data";

const zone = "Europe/Berlin";
const today = (clock: string) => { const [h, m] = clock.split(":").map(Number); const d = new Date(); d.setHours(h!, m!, 0, 0); return d.toISOString(); };
const job = (id: string, name: string, cron: string, paused = false) => ({
  id, name, message: name, schedule: { type: "cron" as const, cron, timezone: zone }, createdAt: "2026-12-01T00:00:00.000Z", paused,
});

export const FIXTURE_SCHEDULES: ScheduleRow[] = [
  { key: "f1", slot: "primary", computer: "Main computer", online: true, alwaysOn: true, sub: "matrix-os · claude", zone, job: job("f1", "Weekday repo audit", "0 9 * * 1-5"), last: { tone: "done", text: "Today 09:00 · 3m" } },
  { key: "f2", slot: "primary", computer: "Main computer", online: true, alwaysOn: true, sub: "Matrix · Sonnet 5", zone, job: job("f2", "Morning brief", "30 7 * * *"), last: { tone: "done", text: "Today 07:30 · 40s" } },
  { key: "f3", slot: "build-server", computer: "build-server", online: true, alwaysOn: true, sub: "kiki · shell", zone, job: job("f3", "Nightly soak test", "0 2 * * *"), last: { tone: "failed", text: "Today 02:00 · exit 1" } },
  { key: "f4", slot: "this-mac", computer: "This Mac", online: false, alwaysOn: false, sub: "matrix-os · codex", zone, job: job("f4", "Release readiness", "0 15 * * 5", true), last: { tone: "idle", text: "Last Fri · 5m" } },
  { key: "f5", slot: "primary", computer: "Main computer", online: true, alwaysOn: true, sub: "Rabbit · Inbox triage", zone, job: job("f5", "Inbox triage", "30 8 * * 1-5"), last: { tone: "needs-you", text: "Today 08:30 · waiting" } },
];

export const FIXTURE_RUNS: RunRow[] = [
  { key: "r1", name: "Weekday repo audit", at: today("09:00"), duration: "running 2m", status: "working", computer: "Main computer", summary: "Running test suite (3/4)", open: "Open" },
  { key: "r2", name: "Nightly soak test", at: today("02:00"), duration: "4m 12s", status: "failed", computer: "build-server", summary: "Soak failed: 3 timeouts in attach. Logs kept 7 days.", open: "Open logs" },
  { key: "r3", name: "Morning brief", at: today("07:30"), duration: "40s", status: "done", computer: "Main computer", summary: "Sent to Telegram", open: "Open" },
  { key: "r4", name: "Inbox triage", at: today("08:30"), duration: "2m 10s", status: "needs-you", computer: "Main computer", summary: "3 drafts waiting for approval", open: "Open" },
];
