import { z } from "zod/v4";

/**
 * M18 Academy on phones (M18.1 today `3361:228918`), shared by Native and Web Mobile.
 *
 * swarm-stub: mirrors cloud-86's `AcademyHomeSchema` (`academy.home`, draft #4266),
 * read leniently. Replace with the producer's schema when it lands (D23).
 */
const Slug = z.string().min(1).max(80);

export const MobileAcademyHomeSchema = z.object({
  today: z.object({ lessonId: Slug, trackId: Slug, title: z.string().max(80), minutes: z.number().int().positive(), position: z.string().max(20), why: z.string().max(120), project: z.string().max(64).nullable() }).nullable(),
  stats: z.object({ lessonsDone: z.number().int().nonnegative(), lessonsThisWeek: z.number().int().nonnegative(), findingsFixed: z.number().int().nonnegative(), findingsTotal: z.number().int().nonnegative(), hoursBackPerWeek: z.number().nonnegative().nullable() }),
  streak: z.object({ current: z.number().int().nonnegative(), best: z.number().int().nonnegative(), freezes: z.number().int().min(0).max(2), week: z.array(z.enum(["done", "missed", "today", "future"])).length(7) }),
  picks: z.array(z.object({ id: z.string().min(1).max(128), title: z.string().max(80), detail: z.string().max(80), severity: z.enum(["low", "medium", "high"]), trackId: Slug, lessonId: Slug, minutes: z.number().int().positive().max(120) })).max(6),
  tracks: z.array(z.object({ id: Slug, title: z.string().max(60), lessonCount: z.number().int().positive(), lessonsDone: z.number().int().nonnegative() })).max(24),
  hasData: z.boolean(),
  refreshFailed: z.boolean(),
});
export type MobileAcademyHome = z.infer<typeof MobileAcademyHomeSchema>;

const DAYS = ["M", "T", "W", "T", "F", "S", "S"] as const;
const SEVERITY = { low: "Low", medium: "Medium", high: "High" } as const;

/**
 * The phone's Academy home. The producer reports lessons this week, not points,
 * so the subtitle counts lessons.
 */
export function academyHomeView(home: MobileAcademyHome) {
  return {
    subtitle: `${home.streak.current}-day streak · ${home.stats.lessonsThisWeek} ${home.stats.lessonsThisWeek === 1 ? "lesson" : "lessons"} this week`,
    today: home.today ? {
      lessonId: home.today.lessonId,
      trackId: home.today.trackId,
      label: `Today · ${home.today.minutes} min`,
      title: home.today.title,
      detail: home.today.project ? `Throwaway worktree on ${home.today.project}.` : home.today.why,
    } : null,
    week: home.streak.week.map((state, index) => ({ day: DAYS[index]!, state })),
    picks: home.picks.map((pick) => ({ id: pick.id, title: pick.title, detail: pick.detail, severity: SEVERITY[pick.severity], fix: `Fix (${pick.minutes}m)`, lessonId: pick.lessonId, trackId: pick.trackId })),
    tracks: home.tracks.map((track) => ({ id: track.id, title: track.title, progress: `${track.lessonsDone} of ${track.lessonCount}`, pct: Math.round((track.lessonsDone / track.lessonCount) * 100) })),
  };
}
