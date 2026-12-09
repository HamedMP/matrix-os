import type {
  AcademyHome, AcademyPeriod, AcademyProfile, AcademySettings, AssignmentCreateRequest, AssignmentSummary, Certificate, CheckResult, EducationPlan,
  ExerciseRun, HistorySource, HistoryUpload, HistoryUploadRequest, LessonStartRequest, TeamOverview, TrackDetail, TrackSummary, WorkshopAction,
  WorkshopConsole, WorkshopSeatBanner,
} from "@matrix-os/contracts/academy";
import type { CallOptions } from "../transport.js";

/**
 * `client.computer(slot).academy.*` (gateway, personal Academy; spec 2796 §8). The fixture
 * (`@matrix-os/ui/academy`) stands in for tests; the gateway serves the same shapes.
 */
export interface AcademyClient {
  home(options?: CallOptions): Promise<AcademyHome>;
  profile(options?: CallOptions): Promise<AcademyProfile>;
  picks: { dismiss(input: { id: string }, options?: CallOptions): Promise<void> };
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
  history: {
    sources(options?: CallOptions): Promise<HistorySource[]>;
    status(options?: CallOptions): Promise<HistoryUpload>;
    upload(input: HistoryUploadRequest, options?: CallOptions): Promise<HistoryUpload>;
  };
  settings: {
    get(options?: CallOptions): Promise<AcademySettings>;
    put(input: Omit<AcademySettings, "revision"> & { baseRevision: number }, options?: CallOptions): Promise<AcademySettings>;
  };
}

/** `client.org(orgId).academy.*` (platform, Academy for teams; spec 2796 §9). Org admins and team leads only. */
export interface AcademyOrgClient {
  overview(input: { orgId: string; period: AcademyPeriod }, options?: CallOptions): Promise<TeamOverview>;
  assignments: {
    list(input: { orgId: string }, options?: CallOptions): Promise<AssignmentSummary[]>;
    create(input: { orgId: string } & AssignmentCreateRequest, options?: CallOptions): Promise<{ id: string; people: number }>;
    nudge(input: { orgId: string; assignmentId: string }, options?: CallOptions): Promise<{ nudged: number }>;
  };
  plans: { get(input: { orgId: string }, options?: CallOptions): Promise<EducationPlan | null> };
}

/** Live workshops (spec 2796 §11): the facilitator console and the participant's seat. */
export interface AcademyWorkshopClient {
  console(input: { workshopId: string }, options?: CallOptions): Promise<WorkshopConsole>;
  act(input: { workshopId: string; action: WorkshopAction }, options?: CallOptions): Promise<WorkshopConsole>;
  seat(options?: CallOptions): Promise<WorkshopSeatBanner | null>;
  raiseHand(input: { workshopId: string; raised: boolean }, options?: CallOptions): Promise<WorkshopSeatBanner>;
}
