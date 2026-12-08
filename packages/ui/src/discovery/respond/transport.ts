import { MyInterviewSchema, MyNameRequestListSchema, RespondentSessionSchema, type MyNameRequest, discoveryErrorMessage, isDiscoveryErrorCode, type MyInterview, type RespondentSession, type VoiceOpen } from "@matrix-os/contracts/discovery";
import type { z } from "zod/v4";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

/** What the respondent screens need, whether the person is a Matrix member or came through a public link. */
export interface RespondentTransport {
  mine(signal?: AbortSignal): Promise<MyInterview>;
  /** `cardHash`: the consent card the person read (from `mine`). */
  start(cardHash: string): Promise<RespondentSession>;
  decline(cardHash: string): Promise<void>;
  get(sessionId: string): Promise<RespondentSession>;
  answer(sessionId: string, baseRevision: number, text: string): Promise<RespondentSession>;
  control(sessionId: string, baseRevision: number, action: "pause" | "resume" | "end"): Promise<RespondentSession>;
  editSegment(sessionId: string, seq: number, baseRevision: number, text: string): Promise<RespondentSession>;
  share(sessionId: string, baseRevision: number, choices: { showName: boolean; keepAudio: boolean }): Promise<RespondentSession>;
  deleteEverything(sessionId: string, confirm: string): Promise<void>;
  nameRequests(signal?: AbortSignal): Promise<MyNameRequest[]>;
  decideName(requestId: string, decision: "revealed" | "declined"): Promise<void>;
  withdraw(confirm: string): Promise<void>;
  /** A4: members only. Public-link respondents type (their browser has no route to the voice socket yet). */
  voice?: { open(sessionId: string): Promise<VoiceOpen>; ready(sessionId: string, voiceSessionId: string): Promise<void> };
}

/** A member answering inside Matrix (R5). */
export function memberTransport(client: DiscoveryClient, programmeId: string, interviewId: string): RespondentTransport {
  return {
    mine: (signal) => client.sessions.mine(programmeId, interviewId, signal),
    start: (cardHash) => client.sessions.start(programmeId, interviewId, cardHash),
    decline: async (cardHash) => { await client.sessions.decline(programmeId, interviewId, cardHash); },
    get: (id) => client.sessions.get(id),
    answer: (id, rev, text) => client.sessions.answer(id, rev, text),
    control: (id, rev, action) => client.sessions.control(id, rev, action),
    voice: {
      open: (id) => client.sessions.openVoice(id),
      ready: async (id, voiceSessionId) => { await client.sessions.voiceReady(id, voiceSessionId); },
    },
    editSegment: (id, seq, rev, text) => client.sessions.editSegment(id, seq, rev, text),
    share: (id, rev, choices) => client.sessions.share(id, rev, choices),
    deleteEverything: async (id, confirm) => { await client.sessions.deleteEverything(id, confirm); },
    nameRequests: async (signal) => (await client.privacy.myNameRequests(signal)).items,
    decideName: async (id, decision) => { await client.privacy.decideName(id, decision); },
    withdraw: async (confirm) => { await client.privacy.withdraw(programmeId, confirm); },
  };
}

/** An outside respondent on `/talk/<slug>`: every action goes to the platform, which relays it to the host computer. */
export function publicLinkTransport(options: { baseUrl: string; slug: string; fetch?: typeof fetch }): RespondentTransport {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(10_000) }));
  const url = `${options.baseUrl.replace(/\/$/, "")}/api/discovery/public/${encodeURIComponent(options.slug)}/rpc`;
  async function rpc<T>(schema: z.ZodType<T> | null, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(url, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: signal ?? AbortSignal.timeout(10_000) });
    } catch (error: unknown) {
      if (signal?.aborted) throw error;
      throw new DiscoveryClientError("unavailable", 0);
    }
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (!response.ok) {
      const code = payload && typeof payload === "object" ? (payload as { error?: unknown }).error : undefined;
      throw new DiscoveryClientError(isDiscoveryErrorCode(code) ? code : response.status === 401 ? "unauthorized" : "server_error", response.status);
    }
    if (!schema) return undefined as T;
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new DiscoveryClientError("server_error", response.status);
    return parsed.data;
  }
  return {
    mine: (signal) => rpc(MyInterviewSchema, { action: "mine" }, signal),
    start: (cardHash) => rpc(RespondentSessionSchema, { action: "start", cardHash }),
    decline: (cardHash) => rpc(null, { action: "decline", cardHash }),
    get: (sessionId) => rpc(RespondentSessionSchema, { action: "get", sessionId }),
    answer: (sessionId, baseRevision, text) => rpc(RespondentSessionSchema, { action: "answer", sessionId, baseRevision, text }),
    control: (sessionId, baseRevision, control) => rpc(RespondentSessionSchema, { action: "control", sessionId, baseRevision, control }),
    editSegment: (sessionId, seq, baseRevision, text) => rpc(RespondentSessionSchema, { action: "edit", sessionId, seq, baseRevision, text }),
    share: (sessionId, baseRevision, choices) => rpc(RespondentSessionSchema, { action: "share", sessionId, baseRevision, ...choices }),
    deleteEverything: (sessionId, confirm) => rpc(null, { action: "delete", sessionId, confirm }),
    nameRequests: async (signal) => (await rpc(MyNameRequestListSchema, { action: "nameRequests" }, signal)).items,
    decideName: (requestId, decision) => rpc(null, { action: "decideName", requestId, decision }),
    withdraw: (confirm) => rpc(null, { action: "withdraw", confirm }),
  };
}

export { discoveryErrorMessage };
