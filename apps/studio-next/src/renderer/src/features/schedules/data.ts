import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { computerBase, listJobs, type CronJob, type CronScheduleInput } from "./cron-api";
import { FIXTURE_RUNS, FIXTURE_SCHEDULES } from "./fixtures";
import { whenLabel } from "./schedule-time";

export const LOCAL_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const POLL_MS = 30_000;

export type RunTone = "done" | "failed" | "needs-you" | "working" | "idle";

/** One schedule row (3e.2): a cron job and the computer it runs on. */
export interface ScheduleRow {
  key: string;
  slot: string;
  computer: string;
  online: boolean;
  /** False for a laptop: it runs only while awake (3e.2 footnote). */
  alwaysOn: boolean;
  sub: string;
  zone: string;
  job: CronJob;
  last: { tone: RunTone; text: string } | null;
}

/** One run (3e.4). Gateway cron keeps only the latest run per schedule, so live rows are one per schedule. */
export interface RunRow { key: string; name: string; at: string; duration: string; status: RunTone; computer: string; summary: string; open: string | null }

export type SchedulesView = "schedules" | "runs" | "tasks";
export interface Draft { name: string; message: string; schedule?: CronScheduleInput; slot?: string }

interface SchedulesUi {
  view: SchedulesView;
  draft: Draft | null;
  setView(view: SchedulesView): void;
  openDraft(draft?: Draft): void;
  closeDraft(): void;
}
export const useSchedulesUi = create<SchedulesUi>((set) => ({
  view: "schedules",
  draft: null,
  setView: (view) => set({ view }),
  openDraft: (draft = { name: "", message: "" }) => set({ draft }),
  closeDraft: () => set({ draft: null }),
}));

export interface SchedulesData {
  status: "loading" | "ready" | "error";
  rows: ScheduleRow[];
  runs: RunRow[];
  /** Computers that didn't answer, by label. */
  unreachable: string[];
  reload(): Promise<void>;
}

export function zoneOf(job: CronJob): string {
  return job.schedule.type === "cron" && job.schedule.timezone ? job.schedule.timezone : LOCAL_ZONE;
}

/** Every computer's schedules, read in parallel; one computer failing never hides the others. */
export function useSchedules(): SchedulesData {
  const client = useClient();
  const { computers } = useComputers();
  const fixture = fixtureActive("figma");
  const [state, setState] = useState<Omit<SchedulesData, "reload">>(() => (fixture
    ? { status: "ready", rows: FIXTURE_SCHEDULES, runs: FIXTURE_RUNS, unreachable: [] }
    : { status: "loading", rows: [], runs: [], unreachable: [] }));
  const slots = computers.map((computer) => `${computer.slot}:${computer.health}`).join(",");

  const reload = useCallback(async () => {
    if (fixture) return;
    const targets = computers.length ? computers.filter((computer) => computer.health !== "offline") : [{ slot: "primary", label: "Main computer", kind: "cloud" as const }];
    const results = await Promise.all(targets.map(async (computer) => {
      try {
        const jobs = await listJobs(await computerBase(client, computer.slot));
        return { computer, jobs };
      } catch (error: unknown) {
        console.warn("[schedules] a computer's schedules are unavailable", error instanceof Error ? error.name : "UnknownError");
        return { computer, jobs: null };
      }
    }));
    const now = new Date();
    const rows: ScheduleRow[] = results.flatMap(({ computer, jobs }) => (jobs ?? []).map((job) => ({
      key: `${computer.slot}:${job.id}`,
      slot: computer.slot,
      computer: computer.label,
      online: true,
      alwaysOn: computer.kind !== "this-mac" && computer.kind !== "offline-laptop",
      sub: `Matrix · ${job.message.slice(0, 60)}`,
      zone: zoneOf(job),
      job,
      last: job.lastRunAt ? { tone: "done" as const, text: whenLabel(job.lastRunAt, now, zoneOf(job)) } : null,
    })));
    const runs: RunRow[] = rows.filter((row) => row.job.lastRunAt).map((row) => ({
      key: row.key, name: row.job.name, at: row.job.lastRunAt!, duration: "—", status: "done" as const, computer: row.computer, summary: "Sent to Matrix", open: null,
    })).sort((a, b) => b.at.localeCompare(a.at));
    setState({
      status: results.every((result) => result.jobs === null) ? "error" : "ready",
      rows: rows.sort((a, b) => a.job.name.localeCompare(b.job.name)),
      runs,
      unreachable: results.filter((result) => result.jobs === null).map((result) => result.computer.label),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `slots` stands for the computer list.
  }, [client, fixture, slots]);

  useEffect(() => {
    void reload();
    if (fixture) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [reload, fixture]);

  return { ...state, reload };
}
