import type {
  AcademyHome, AcademyProfile, AcademySettings, AssignmentCreateRequest, Certificate, CheckResult, ExerciseRun, LessonStartRequest, TeamOverview,
  TrackDetail, TrackSummary,
} from "@matrix-os/contracts/academy";
import type { CallOptions } from "../transport.js";

/**
 * `client.computer(slot).academy.*` (gateway, personal Academy; spec 2796 §8). The skeleton ships an
 * in-memory fixture (`@matrix-os/ui/academy`); the backend layer binds these to `/api/academy/*`.
 */
export interface AcademyClient {
  home(options?: CallOptions): Promise<AcademyHome>;
  profile(options?: CallOptions): Promise<AcademyProfile>;
  tracks: {
    list(options?: CallOptions): Promise<TrackSummary[]>;
    get(input: { trackId: string }, options?: CallOptions): Promise<TrackDetail>;
  };
  lessons: { start(input: LessonStartRequest, options?: CallOptions): Promise<ExerciseRun> };
  runs: {
    check(input: { runId: string }, options?: CallOptions): Promise<CheckResult>;
    keep(input: { runId: string }, options?: CallOptions): Promise<ExerciseRun>;
    discard(input: { runId: string }, options?: CallOptions): Promise<void>;
  };
  certificates: {
    list(options?: CallOptions): Promise<Certificate[]>;
    publish(input: { id: string }, options?: CallOptions): Promise<Certificate>;
    unpublish(input: { id: string }, options?: CallOptions): Promise<Certificate>;
  };
  settings: {
    get(options?: CallOptions): Promise<AcademySettings>;
    put(input: Omit<AcademySettings, "revision"> & { baseRevision: number }, options?: CallOptions): Promise<AcademySettings>;
  };
}

/** `client.org(orgId).academy.*` (platform, Academy for teams; spec 2796 §9). */
export interface AcademyOrgClient {
  overview(input: { orgId: string; period: "week" | "month" | "quarter"; groupId?: string }, options?: CallOptions): Promise<TeamOverview>;
  assignments: { create(input: { orgId: string } & AssignmentCreateRequest, options?: CallOptions): Promise<{ id: string }> };
}
