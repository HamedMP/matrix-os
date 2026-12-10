import type { AcademyHome, Lesson, TrackSummary } from "@matrix-os/contracts/academy";
import { ACADEMY_CATALOG, type CatalogTrack } from "@matrix-os/contracts/academy";

/** Pure progress derivations shared by home, tracks and runs (no I/O). */
export interface ProgressRow { lessonId: string; trackId: string; doneAt: Date; fromHistory: boolean; points: number }

const DAY_MS = 86_400_000;

function dayKey(at: Date): number {
  return Math.floor(at.getTime() / DAY_MS);
}

/** Streak over UTC days with at least one finished lesson; the week strip runs Monday to Sunday. */
export function streakOf(progress: readonly ProgressRow[], now: Date): AcademyHome["streak"] {
  const days = new Set(progress.map((row) => dayKey(row.doneAt)));
  const today = dayKey(now);
  let current = 0;
  for (let day = days.has(today) ? today : today - 1; days.has(day); day -= 1) current += 1;
  let best = 0;
  let run = 0;
  for (const day of [...days].sort((a, b) => a - b)) {
    run = days.has(day - 1) ? run + 1 : 1;
    best = Math.max(best, run);
  }
  const monday = today - ((now.getUTCDay() + 6) % 7);
  const week = Array.from({ length: 7 }, (_, index) => {
    const day = monday + index;
    if (days.has(day)) return "done" as const;
    if (day === today) return "today" as const;
    return day < today ? "missed" as const : "future" as const;
  });
  return { current, best: Math.max(best, current), freezes: current >= 7 ? 1 : 0, week };
}

export function lessonsDoneIn(track: CatalogTrack, done: ReadonlySet<string>): number {
  return track.lessons.filter((lesson) => done.has(lesson.id)).length;
}

export function trackSummary(track: CatalogTrack, done: ReadonlySet<string>, tag: string | null = null): TrackSummary {
  return {
    id: track.id, version: track.version, title: track.title, blurb: track.blurb, roles: track.roles, lessonCount: track.lessons.length,
    lessonsDone: lessonsDoneIn(track, done), estimate: track.estimate, meta: track.meta, tag: tag ?? track.roles[0] ?? null,
  };
}

/**
 * Lesson states: done ones stay done; the first open lesson is in progress once the track started (else
 * not started), the next one is open, and the rest stay locked until those are done.
 */
export function lessonStates(track: CatalogTrack, progress: ReadonlyMap<string, ProgressRow>): Lesson[] {
  const started = track.lessons.some((lesson) => progress.has(lesson.id));
  let open = 0;
  return track.lessons.map((lesson) => {
    const row = progress.get(lesson.id);
    let state: Lesson["state"] = "locked";
    if (row) state = "done";
    else if (open === 0) { state = started ? "in_progress" : "not_started"; open += 1; }
    else if (open === 1) { state = "not_started"; open += 1; }
    return {
      id: lesson.id, trackId: track.id, title: lesson.title, mins: lesson.mins, summary: lesson.summary, body: lesson.body, keyIdea: lesson.keyIdea,
      task: lesson.task, points: lesson.points, hints: lesson.hints, checks: lesson.checks.map((check) => check.label), skills: [],
      doneFromHistory: row?.fromHistory ?? false, doneAt: row ? row.doneAt.toISOString() : null, state,
    };
  });
}

/** The next lesson to do: the first open lesson of the most recently active started track. */
export function nextLesson(progress: readonly ProgressRow[]): { track: CatalogTrack; index: number } | null {
  const done = new Set(progress.map((row) => row.lessonId));
  const byRecent = [...progress].sort((a, b) => b.doneAt.getTime() - a.doneAt.getTime());
  const order = [...new Set(byRecent.map((row) => row.trackId))];
  for (const trackId of order) {
    const track = ACADEMY_CATALOG.find((entry) => entry.id === trackId);
    const index = track ? track.lessons.findIndex((lesson) => !done.has(lesson.id)) : -1;
    if (track && index >= 0) return { track, index };
  }
  return null;
}

export function isAdventSeason(now: Date): boolean {
  return now.getUTCMonth() === 11 && now.getUTCDate() <= 24;
}
