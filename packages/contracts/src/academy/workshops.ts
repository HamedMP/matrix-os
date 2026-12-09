import { z } from "zod/v4";
import { RabbitLookSchema } from "../rabbits/look.js";
import { AcademyIdSchema } from "./base.js";

/**
 * Live workshops (spec 2796 §11, Figma 86.13, 86.14, 86.16): a facilitator console over a cohort of seats,
 * a leaderboard in Advent points (never tokens), and the participant's seat banner. Behind
 * `studio_v2_academy_workshops`.
 */
const Text = (max: number) => z.string().max(max);
const Timestamp = z.string().datetime();
const Count = z.number().int().nonnegative();
/** People choose a nickname; the console never shows more than that. */
const Nickname = z.string().min(1).max(40);

export const WorkshopSeatSchema = z.strictObject({
  seat: z.number().int().positive().max(999),
  nickname: Nickname,
  state: z.enum(["passed", "working", "stuck"]),
  flag: z.strictObject({ kind: z.enum(["hand_up", "idle"]), since: Timestamp }).nullable(),
  /** "Exercise 3 · agent planning". */
  line: Text(80),
  /** The seat's latest agent step in one mono line: "pnpm test · 3 failing". */
  step: Text(80),
  stepTone: z.enum(["ok", "running", "error"]),
});
export type WorkshopSeat = z.infer<typeof WorkshopSeatSchema>;

export const LeaderboardRowSchema = z.strictObject({
  rank: z.number().int().positive(),
  nickname: Nickname,
  look: RabbitLookSchema,
  done: Count,
  total: Count,
  points: Count,
});
export type LeaderboardRow = z.infer<typeof LeaderboardRowSchema>;

export const WorkshopConsoleSchema = z.strictObject({
  id: AcademyIdSchema,
  title: Text(80),
  orgName: Text(80),
  seatsTotal: Count,
  facilitator: Text(80),
  startedAt: Timestamp,
  paused: z.boolean(),
  ended: z.boolean(),
  exercise: z.strictObject({
    index: z.number().int().positive(),
    total: z.number().int().positive(),
    title: Text(80),
    endsAt: Timestamp,
    counts: z.strictObject({ passed: Count, working: Count, stuck: Count }),
  }),
  seats: z.array(WorkshopSeatSchema).max(64),
  moreSeats: Count,
  leaderboard: z.array(LeaderboardRowSchema).max(10),
  scoring: Text(80),
});
export type WorkshopConsole = z.infer<typeof WorkshopConsoleSchema>;

export const WorkshopActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("pause_all") }),
  z.strictObject({ type: z.literal("resume_all") }),
  z.strictObject({ type: z.literal("end") }),
  z.strictObject({ type: z.literal("push_next") }),
  z.strictObject({ type: z.literal("send_hint"), text: z.string().min(1).max(280) }),
]);
export type WorkshopAction = z.infer<typeof WorkshopActionSchema>;

/** The participant's banner on their seat (86.14). */
export const WorkshopSeatBannerSchema = z.strictObject({
  workshopId: AcademyIdSchema,
  title: Text(80),
  facilitator: Text(80),
  endsAt: Timestamp,
  rank: z.number().int().positive().nullable(),
  points: Count,
  nickname: Nickname,
  seat: z.number().int().positive().max(999),
  handRaised: z.boolean(),
});
export type WorkshopSeatBanner = z.infer<typeof WorkshopSeatBannerSchema>;
