import type { z } from "zod/v4";
import { z as zod } from "zod/v4";
import {
  CONSENT_POLICY_VERSION,
  DELETE_CONFIRMATION,
  MyInterviewSchema,
  RespondentSessionSchema,
  SharedTranscriptListSchema,
  InterviewListSchema,
  InterviewResultsSchema,
  IdeaListSchema,
  PatternListSchema,
  QuestionnaireInviteResultSchema,
  QuestionnairePeopleSchema,
  QuestionnaireRemindResultSchema,
  QuestionnaireBreakdownSchema,
  DiscoveryIntegrationsSchema,
  ProgrammeInvitationListSchema,
  type InvitationFilter,
  ReportCompareSchema,
  ReportSnapshotSchema,
  ReportVersionListSchema,
  VoiceOpenSchema,
  MaturitySchema,
  PlaybookListSchema,
  ReadinessSchema,
  type ReadinessAnswer,
  ProjectListSchema,
  ProjectSchema,
  type ProjectStage,
  InterviewAnalyticsSchema,
  IdeaSchema,
  type IdeaInput,
  type IdeaStatus,
  MyQuestionnaireSchema,
  QuestionnaireListSchema,
  QuestionnaireResponsesSchema,
  QuestionnaireSchema,
  QuestionnaireTemplateSchema,
  type AnswerValue,
  type QuestionnaireDraft,
  MyNameRequestListSchema,
  ParticipantListSchema,
  ParticipantRowSchema,
  PrivacyOverviewSchema,
  DiscoverySettingsSchema,
  NameRevealSummarySchema,
  type DiscoverySettings,
  InterviewSchema,
  InvitationBatchResultSchema,
  InvitationListSchema,
  RemindResultSchema,
  type Interview,
  type InterviewDraft,
  type InvitationBatch,
  DiscoveryEventPageSchema,
  DiscoveryStatusSchema,
  ProgrammeDetailSchema,
  ProgrammeListSchema,
  ProgrammeOverviewSchema,
  discoveryErrorMessage,
  isDiscoveryErrorCode,
  type CreateProgrammeRequest,
  type DiscoveryErrorCode,
  type ProgrammeDetail,
  type ProgrammeRabbitRole,
  type UpdateProgrammeRequest,
} from "@matrix-os/contracts/discovery";

export const DISCOVERY_REQUEST_TIMEOUT_MS = 10_000;

/** A failed Discover call. `code` is allowlisted; `message` is safe copy for the UI. */
export class DiscoveryClientError extends Error {
  constructor(readonly code: DiscoveryErrorCode, readonly status: number, readonly current?: ProgrammeDetail, readonly currentInterview?: Interview) {
    super(discoveryErrorMessage(code));
    this.name = "DiscoveryClientError";
  }
}

export interface DiscoveryClientOptions {
  /** Gateway origin plus any `/vm/<handle>` prefix; "" for same-origin. */
  baseUrl: string;
  fetch?: typeof fetch;
  headers?: () => Record<string, string>;
  timeoutMs?: number;
  /** Maps `/api/discovery/...` to a URL (Electron adds its runtime selector). Defaults to baseUrl + path. */
  resolveUrl?: (path: string) => string;
}

/**
 * swarm-stub: client.discovery from WS-2 (`@matrix-os/client`). Same method
 * names and page shapes, over plain fetch; the integrator swaps the transport.
 */
export function createDiscoveryClient(options: DiscoveryClientOptions) {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(DISCOVERY_REQUEST_TIMEOUT_MS) }));
  const base = options.baseUrl.replace(/\/$/, "");
  const resolveUrl = options.resolveUrl ?? ((path: string) => `${base}${path}`);

  async function call<T>(schema: z.ZodType<T>, path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? DISCOVERY_REQUEST_TIMEOUT_MS);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await doFetch(resolveUrl(`/api/discovery${path}`), {
        method: init.method ?? "GET",
        credentials: "include",
        headers: { ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...(options.headers?.() ?? {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal,
      });
    } catch (error: unknown) {
      if (error instanceof Error && error.name === "AbortError" && init.signal?.aborted) throw error;
      throw new DiscoveryClientError("unavailable", 0);
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (!response.ok) {
      const record = (body && typeof body === "object" ? body : {}) as { error?: unknown; current?: unknown };
      const code = isDiscoveryErrorCode(record.error) ? record.error : "server_error";
      const current = code === "revision_conflict" ? ProgrammeDetailSchema.safeParse(record.current) : null;
      const currentInterview = code === "revision_conflict" ? InterviewSchema.safeParse(record.current) : null;
      throw new DiscoveryClientError(code, response.status, current?.success ? current.data : undefined, currentInterview?.success ? currentInterview.data : undefined);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new DiscoveryClientError("server_error", response.status);
    return parsed.data;
  }

  return {
    status: (signal?: AbortSignal) => call(DiscoveryStatusSchema, "/status", { signal }),
    programmes: {
      list: (params: { cursor?: string; limit?: number } = {}, signal?: AbortSignal) => {
        const query = new URLSearchParams();
        if (params.cursor) query.set("cursor", params.cursor);
        if (params.limit) query.set("limit", String(params.limit));
        const suffix = query.size ? `?${query}` : "";
        return call(ProgrammeListSchema, `/programmes${suffix}`, { signal });
      },
      create: (body: CreateProgrammeRequest) => call(ProgrammeDetailSchema, "/programmes", { method: "POST", body }),
      get: (programmeId: string, signal?: AbortSignal) => call(ProgrammeDetailSchema, `/programmes/${encodeURIComponent(programmeId)}`, { signal }),
      update: (programmeId: string, body: UpdateProgrammeRequest) => call(ProgrammeDetailSchema, `/programmes/${encodeURIComponent(programmeId)}`, { method: "PATCH", body }),
      overview: (programmeId: string, signal?: AbortSignal) => call(ProgrammeOverviewSchema, `/programmes/${encodeURIComponent(programmeId)}/overview`, { signal }),
      events: (programmeId: string, after: number, signal?: AbortSignal) => call(DiscoveryEventPageSchema, `/programmes/${encodeURIComponent(programmeId)}/events?after=${after}`, { signal }),
      personas: (signal?: AbortSignal) => call(PersonaListSchema, "/voice/personas", { signal }),
      retryHatch: (programmeId: string, role: ProgrammeRabbitRole) => call(ProgrammeDetailSchema, `/programmes/${encodeURIComponent(programmeId)}/rabbits/${role}/retry-hatch`, { method: "POST", body: {} }),
    },
    interviews: {
      list: (programmeId: string, signal?: AbortSignal) => call(InterviewListSchema, `/programmes/${enc(programmeId)}/interviews`, { signal }),
      get: (programmeId: string, interviewId: string, signal?: AbortSignal) => call(InterviewSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}`, { signal }),
      create: (programmeId: string, draft: InterviewDraft) => call(InterviewSchema, `/programmes/${enc(programmeId)}/interviews`, { method: "POST", body: { draft } }),
      update: (programmeId: string, interviewId: string, baseRevision: number, draft: InterviewDraft) =>
        call(InterviewSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}`, { method: "PUT", body: { baseRevision, draft } }),
      publish: (programmeId: string, interviewId: string, baseRevision: number) =>
        call(InterviewSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/publish`, { method: "POST", body: { baseRevision } }),
      archive: (programmeId: string, interviewId: string, baseRevision: number) =>
        call(InterviewSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/archive`, { method: "POST", body: { baseRevision } }),
    },
    invitations: {
      across: (programmeId: string, filter: InvitationFilter, signal?: AbortSignal) => {
        const query = new URLSearchParams(Object.entries(filter).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
        return call(ProgrammeInvitationListSchema, `/programmes/${enc(programmeId)}/invitations${query.size ? `?${query}` : ""}`, { signal });
      },
      list: (programmeId: string, interviewId: string, signal?: AbortSignal) => call(InvitationListSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/invitations`, { signal }),
      send: (programmeId: string, interviewId: string, batch: InvitationBatch) =>
        call(InvitationBatchResultSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/invitations`, { method: "POST", body: batch }),
      remind: (programmeId: string, interviewId: string, invitationIds: string[]) =>
        call(RemindResultSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/invitations/remind`, { method: "POST", body: { invitationIds } }),
    },
    analytics: {
      interviews: (programmeId: string | null, signal?: AbortSignal) => call(InterviewAnalyticsSchema, `/analytics/interviews${programmeId ? `?programmeId=${enc(programmeId)}` : ""}`, { signal }),
      interviewsCsvUrl: (programmeId: string | null) => resolveUrl(`/api/discovery/analytics/interviews.csv${programmeId ? `?programmeId=${enc(programmeId)}` : ""}`),
    },
    reports: {
      list: (programmeId: string, signal?: AbortSignal) => call(ReportVersionListSchema, `/programmes/${enc(programmeId)}/reports`, { signal }),
      create: (programmeId: string) => call(ReportSnapshotSchema, `/programmes/${enc(programmeId)}/reports`, { method: "POST", body: {} }),
      get: (programmeId: string, version: number, signal?: AbortSignal) => call(ReportSnapshotSchema, `/programmes/${enc(programmeId)}/reports/${version}`, { signal }),
      compare: (programmeId: string, version: number, signal?: AbortSignal) => call(ReportCompareSchema, `/programmes/${enc(programmeId)}/reports/${version}/compare`, { signal }),
      pdfUrl: (programmeId: string, version: number) => resolveUrl(`/api/discovery/programmes/${enc(programmeId)}/reports/${version}/pdf`),
    },
    projects: {
      list: (programmeId: string, signal?: AbortSignal) => call(ProjectListSchema, `/programmes/${enc(programmeId)}/projects`, { signal }),
      move: (programmeId: string, ideaId: string, baseRevision: number, stage: ProjectStage) => call(ProjectSchema, `/programmes/${enc(programmeId)}/projects/${enc(ideaId)}/move`, { method: "POST", body: { baseRevision, stage } }),
    },
    adoption: {
      readiness: (programmeId: string, signal?: AbortSignal) => call(ReadinessSchema, `/programmes/${enc(programmeId)}/readiness`, { signal }),
      saveReadiness: (programmeId: string, baseRevision: number, answers: Record<string, ReadinessAnswer>, finish = false) => call(ReadinessSchema, `/programmes/${enc(programmeId)}/readiness`, { method: "PUT", body: { baseRevision, answers, finish } }),
      maturity: (programmeId: string, signal?: AbortSignal) => call(MaturitySchema, `/programmes/${enc(programmeId)}/maturity`, { signal }),
      playbooks: (programmeId: string, signal?: AbortSignal) => call(PlaybookListSchema, `/programmes/${enc(programmeId)}/playbooks`, { signal }),
      setProgress: (programmeId: string, playbookId: string, itemKey: string, done: boolean) => call(zod.strictObject({ ok: zod.literal(true) }), `/programmes/${enc(programmeId)}/playbooks/${enc(playbookId)}/progress`, { method: "PUT", body: { itemKey, done } }),
    },
    catalog: {
      automations: (programmeId: string | null, signal?: AbortSignal) => call(PatternListSchema, `/catalog/automations${programmeId ? `?programmeId=${enc(programmeId)}` : ""}`, { signal }),
    },
    ideas: {
      list: (programmeId: string, signal?: AbortSignal) => call(IdeaListSchema, `/programmes/${enc(programmeId)}/ideas`, { signal }),
      create: (programmeId: string, input: IdeaInput) => call(IdeaSchema, `/programmes/${enc(programmeId)}/ideas`, { method: "POST", body: input }),
      fromFinding: (programmeId: string, findingId: string) => call(IdeaSchema, `/programmes/${enc(programmeId)}/ideas`, { method: "POST", body: { findingId } }),
      update: (programmeId: string, id: string, baseRevision: number, input: IdeaInput) => call(IdeaSchema, `/programmes/${enc(programmeId)}/ideas/${enc(id)}`, { method: "PUT", body: { baseRevision, input } }),
      setStatus: (programmeId: string, id: string, baseRevision: number, status: IdeaStatus, reason?: string) =>
        call(IdeaSchema, `/programmes/${enc(programmeId)}/ideas/${enc(id)}/status`, { method: "POST", body: { baseRevision, status, ...(reason ? { reason } : {}) } }),
    },
    questionnaires: {
      templates: (signal?: AbortSignal) => call(zod.strictObject({ items: zod.array(QuestionnaireTemplateSchema).max(20) }), "/questionnaire-templates", { signal }),
      list: (programmeId: string, signal?: AbortSignal) => call(QuestionnaireListSchema, `/programmes/${enc(programmeId)}/questionnaires`, { signal }),
      create: (programmeId: string, input: { templateId: string } | { draft: QuestionnaireDraft }) => call(QuestionnaireSchema, `/programmes/${enc(programmeId)}/questionnaires`, { method: "POST", body: input }),
      update: (programmeId: string, id: string, baseRevision: number, draft: QuestionnaireDraft, status?: "published" | "closed") =>
        call(QuestionnaireSchema, `/programmes/${enc(programmeId)}/questionnaires/${enc(id)}`, { method: "PUT", body: { baseRevision, draft, ...(status ? { status } : {}) } }),
      responses: (programmeId: string, id: string, signal?: AbortSignal) => call(QuestionnaireResponsesSchema, `/programmes/${enc(programmeId)}/questionnaires/${enc(id)}/responses`, { signal }),
      csvUrl: (programmeId: string, id: string) => resolveUrl(`/api/discovery/programmes/${enc(programmeId)}/questionnaires/${enc(id)}/responses.csv`),
      mine: (programmeId: string, id: string, signal?: AbortSignal) => call(MyQuestionnaireSchema, `/programmes/${enc(programmeId)}/questionnaires/${enc(id)}/mine`, { signal }),
      saveAnswer: (programmeId: string, id: string, questionId: string, answer: AnswerValue | null) =>
        call(OkSchema, `/programmes/${enc(programmeId)}/questionnaires/${enc(id)}/answers`, { method: "PUT", body: { questionId, answer } }),
      submit: (programmeId: string, id: string) => call(OkSchema, `/programmes/${enc(programmeId)}/questionnaires/${enc(id)}/submit`, { method: "POST", body: {} }),
      /** R16: invite people (≤100 per call), list them with progress, remind (≤100 per call). */
      invite: (programmeId: string, id: string, people: InvitationBatch["people"], message = "") =>
        call(QuestionnaireInviteResultSchema, `/programmes/${enc(programmeId)}/questionnaires/${enc(id)}/invitations`, { method: "POST", body: { people, message } }),
      people: (programmeId: string, id: string, signal?: AbortSignal) => call(QuestionnairePeopleSchema, `/programmes/${enc(programmeId)}/questionnaires/${enc(id)}/people`, { signal }),
      remind: (programmeId: string, id: string, invitationIds: string[]) =>
        call(QuestionnaireRemindResultSchema, `/programmes/${enc(programmeId)}/questionnaires/${enc(id)}/invitations/remind`, { method: "POST", body: { invitationIds } }),
      breakdown: (programmeId: string, id: string, by: "team" | "role", signal?: AbortSignal) =>
        call(QuestionnaireBreakdownSchema, `/programmes/${enc(programmeId)}/questionnaires/${enc(id)}/responses/breakdown?by=${by}`, { signal }),
    },
    integrations: {
      get: (signal?: AbortSignal) => call(DiscoveryIntegrationsSchema, "/integrations", { signal }),
      update: (baseRevision: number, patch: { emailCodesForOutsiders?: boolean; voicePersona?: string | null }) =>
        call(DiscoveryIntegrationsSchema, "/integrations/settings", { method: "PATCH", body: { baseRevision, ...patch } }),
    },
    privacy: {
      get: (signal?: AbortSignal) => call(PrivacyOverviewSchema, "/privacy", { signal }),
      updateSettings: (baseRevision: number, settings: Omit<DiscoverySettings, "revision">) => call(DiscoverySettingsSchema, "/settings", { method: "PUT", body: { baseRevision, settings } }),
      participants: (programmeId: string, signal?: AbortSignal) => call(ParticipantListSchema, `/programmes/${enc(programmeId)}/participants`, { signal }),
      updateLabels: (programmeId: string, participantId: string, baseRevision: number, roleLabel: string, teamLabel: string) =>
        call(ParticipantRowSchema, `/programmes/${enc(programmeId)}/participants/${enc(participantId)}`, { method: "PATCH", body: { baseRevision, roleLabel, teamLabel } }),
      erase: (programmeId: string, participantId: string, confirm: string) => call(zod.object({ interviews: zod.number() }), `/programmes/${enc(programmeId)}/participants/${enc(participantId)}/erase`, { method: "POST", body: { confirm } }),
      askName: (programmeId: string, findingId: string, reason: string) => call(zod.object({ asked: zod.number() }), `/programmes/${enc(programmeId)}/findings/${enc(findingId)}/name-requests`, { method: "POST", body: { reason } }),
      nameSummary: (programmeId: string, interviewId: string, signal?: AbortSignal) => call(zod.strictObject({ items: zod.array(NameRevealSummarySchema).max(500) }), `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/name-requests`, { signal }),
      myNameRequests: (signal?: AbortSignal) => call(MyNameRequestListSchema, "/me/name-requests", { signal }),
      decideName: (requestId: string, decision: "revealed" | "declined") => call(OkSchema, `/me/name-requests/${enc(requestId)}`, { method: "POST", body: { decision } }),
      withdraw: (programmeId: string, confirm: string) => call(OkSchema, `/programmes/${enc(programmeId)}/withdraw`, { method: "POST", body: { confirm } }),
    },
    links: {
      list: (programmeId: string, interviewId: string, signal?: AbortSignal) => call(LinkListSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/links`, { signal }),
      create: (programmeId: string, interviewId: string, expiresInDays: number) => call(zod.object({ slug: zod.string(), expiresAt: zod.string() }), `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/links`, { method: "POST", body: { expiresInDays } }),
      setStatus: (programmeId: string, interviewId: string, slug: string, status: "active" | "paused" | "revoked") => call(OkSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/links/${enc(slug)}/status`, { method: "POST", body: { status } }),
    },
    results: {
      get: (programmeId: string, interviewId: string, signal?: AbortSignal) => call(InterviewResultsSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/results`, { signal }),
      rerun: (programmeId: string, interviewId: string) => call(zod.strictObject({ queued: zod.number().int().nonnegative() }), `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/analysis/rerun`, { method: "POST", body: {} }),
    },
    sessions: {
      mine: (programmeId: string, interviewId: string, signal?: AbortSignal) => call(MyInterviewSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/mine`, { signal }),
      /** `cardHash` is the consent card the person saw (from `mine`); a changed card answers 409. */
      start: (programmeId: string, interviewId: string, cardHash: string) =>
        call(RespondentSessionSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/sessions`, { method: "POST", body: { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION, cardHash } } }),
      /** `cardHash`: the consent card the person was shown; a changed card answers 409. */
      decline: (programmeId: string, interviewId: string, cardHash: string) =>
        call(OkSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/decline`, { method: "POST", body: { policyVersion: CONSENT_POLICY_VERSION, cardHash, followUp: "none" } }),
      get: (sessionId: string, signal?: AbortSignal) => call(RespondentSessionSchema, `/sessions/${enc(sessionId)}`, { signal }),
      answer: (sessionId: string, baseRevision: number, text: string) => call(RespondentSessionSchema, `/sessions/${enc(sessionId)}/answers`, { method: "POST", body: { baseRevision, text } }),
      control: (sessionId: string, baseRevision: number, action: "pause" | "resume" | "end") => call(RespondentSessionSchema, `/sessions/${enc(sessionId)}/${action}`, { method: "POST", body: { baseRevision } }),
      openVoice: (sessionId: string) => call(VoiceOpenSchema, `/sessions/${enc(sessionId)}/voice`, { method: "POST", body: {} }),
      voiceReady: (sessionId: string, voiceSessionId: string) => call(zod.strictObject({ spoken: zod.boolean() }), `/sessions/${enc(sessionId)}/voice/ready`, { method: "POST", body: { voiceSessionId } }),
      editSegment: (sessionId: string, seq: number, baseRevision: number, text: string) => call(RespondentSessionSchema, `/sessions/${enc(sessionId)}/segments/${seq}`, { method: "PATCH", body: { baseRevision, text } }),
      share: (sessionId: string, baseRevision: number, choices: { showName: boolean; keepAudio: boolean }) => call(RespondentSessionSchema, `/sessions/${enc(sessionId)}/share`, { method: "POST", body: { baseRevision, ...choices } }),
      deleteEverything: (sessionId: string, confirm: string) => call(OkSchema, `/sessions/${enc(sessionId)}`, { method: "DELETE", body: { confirm } }),
      transcripts: (programmeId: string, interviewId: string, signal?: AbortSignal, cursor?: string | null) => call(SharedTranscriptListSchema, `/programmes/${enc(programmeId)}/interviews/${enc(interviewId)}/transcripts${cursor ? `?cursor=${enc(cursor)}` : ""}`, { signal }),
    },
  };
}

const enc = encodeURIComponent;
const OkSchema = zod.strictObject({ ok: zod.literal(true) });
const LinkListSchema = zod.strictObject({
  available: zod.boolean(),
  items: zod.array(zod.strictObject({ slug: zod.string().regex(/^[a-z2-7]{26}$/), status: zod.enum(["active", "paused", "expired"]), expiresAt: zod.string() })).max(20),
});
export { DELETE_CONFIRMATION };
const PersonaListSchema = zod.strictObject({ items: zod.array(zod.string().max(40)).max(20) });

export type DiscoveryClient = ReturnType<typeof createDiscoveryClient>;
