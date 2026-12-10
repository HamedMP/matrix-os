import { SESSION_LIMITS, VOICE_SAY_MAX, type RespondentSession, type VoiceOpen } from "@matrix-os/contracts/discovery";
import type { StudioV2Port } from "../server/studio-v2-startup.js";
import { DiscoveryError } from "./errors.js";
import type { SessionService } from "./session-service.js";

/** What the voice module calls back with when a person finishes an answer. */
export interface DiscoveryVoiceAnswer { sessionId: string; ownerId: string; briefId: string; answer: string; source: "voice" | "typed" }

// swarm-stub: VOICE_INTERVIEW_PORT from WS-14 (same id and shape as packages/gateway/src/voice/live/studio.ts; import the producer's token once WS-14 is on main)
export interface DiscoveryVoicePort {
  registerBrief(briefId: string): () => void;
  say(sessionId: string, text: string): boolean;
  note(sessionId: string, note: { noteId: string; text: string; detail?: string }): boolean;
  onInterviewAnswer(listener: (answer: DiscoveryVoiceAnswer) => void): () => void;
  openForRespondent(input: { principalId: string; briefId: string; turnMode?: "hands_free" | "push_to_talk"; locale?: string }): { sessionId: string; ticket: string; wsPath: string; epoch: number };
}
export const VOICE_INTERVIEW_PORT: StudioV2Port<DiscoveryVoicePort> = { id: "ws14.voice-interview" };

interface Link { discoverySessionId: string; actorId: string; briefId: string; touched: number }

export const VOICE_LINKS_MAX = 256;
export const VOICE_BRIEFS_MAX = 128;
export const VOICE_LINK_TTL_MS = 3 * 60 * 60_000;

/** The question the person is on: the last thing the interviewer said. */
function currentQuestion(session: RespondentSession): string {
  const last = [...session.segments].reverse().find((s) => s.speaker === "interviewer");
  return last?.text ?? "";
}

function speakable(text: string): string {
  return text.length <= VOICE_SAY_MAX ? text : `${text.slice(0, VOICE_SAY_MAX - 1)}…`;
}

/**
 * A4: a member answers their own interview by voice. The voice module (WS-14) owns the
 * microphone, transcription and the socket; Discover registers the interview as a brief,
 * records each finished answer through the same revision-checked path as typed answers,
 * and speaks the next question. The port is read at request time (composer rule), and
 * an absent port is `voice_unavailable`, never a crash: typing always works.
 */
export class DiscoveryVoiceBridge {
  private readonly links = new Map<string, Link>();
  private readonly briefs = new Map<string, () => void>();
  private readonly chains = new Map<string, Promise<void>>();
  private subscribed: { port: DiscoveryVoicePort; off: () => void } | null = null;
  private readonly now: () => number;

  constructor(
    private readonly getPort: () => DiscoveryVoicePort | null,
    private readonly sessions: SessionService,
    private readonly log: (message: string, error?: unknown) => void = (message, error) => console.warn(`[discovery] ${message}`, error ?? ""),
    now?: () => number,
  ) {
    this.now = now ?? Date.now;
  }

  async open(discoverySessionId: string, actorId: string): Promise<VoiceOpen> {
    const session = await this.sessions.get(discoverySessionId, actorId);
    if (session.state !== "active") throw new DiscoveryError("invalid_request");
    const port = this.port();
    const briefId = session.interviewId;
    try {
      this.ensureBrief(port, briefId);
      const opened = port.openForRespondent({ principalId: actorId, briefId, turnMode: "hands_free" });
      this.sweep();
      if (this.links.size >= VOICE_LINKS_MAX) this.links.delete(this.links.keys().next().value!);
      this.links.set(opened.sessionId, { discoverySessionId, actorId, briefId, touched: this.now() });
      return { voiceSessionId: opened.sessionId, ticket: opened.ticket, wsPath: opened.wsPath, epoch: opened.epoch, question: currentQuestion(session) };
    } catch (error: unknown) {
      if (error instanceof DiscoveryError) throw error;
      this.log("voice open failed", error);
      throw new DiscoveryError("voice_unavailable");
    }
  }

  /** The socket is up: speak the question the person is on. */
  async ready(discoverySessionId: string, actorId: string, voiceSessionId: string): Promise<boolean> {
    const link = this.links.get(voiceSessionId);
    if (!link || link.actorId !== actorId || link.discoverySessionId !== discoverySessionId) throw new DiscoveryError("not_found");
    const session = await this.sessions.get(discoverySessionId, actorId);
    link.touched = this.now();
    return this.port().say(voiceSessionId, speakable(currentQuestion(session)));
  }

  close(): void {
    this.subscribed?.off();
    this.subscribed = null;
    for (const off of this.briefs.values()) off();
    this.briefs.clear();
    this.links.clear();
    this.chains.clear();
  }

  private port(): DiscoveryVoicePort {
    const port = this.getPort();
    if (!port) throw new DiscoveryError("voice_unavailable");
    if (this.subscribed?.port !== port) {
      this.subscribed?.off();
      this.briefs.clear();
      this.subscribed = { port, off: port.onInterviewAnswer((answer) => this.enqueue(answer)) };
    }
    return port;
  }

  private ensureBrief(port: DiscoveryVoicePort, briefId: string): void {
    if (this.briefs.has(briefId)) return;
    if (this.briefs.size >= VOICE_BRIEFS_MAX) {
      const [oldest, off] = this.briefs.entries().next().value!;
      off();
      this.briefs.delete(oldest);
    }
    this.briefs.set(briefId, port.registerBrief(briefId));
  }

  private sweep(): void {
    const cutoff = this.now() - VOICE_LINK_TTL_MS;
    for (const [id, link] of this.links) if (link.touched < cutoff) this.links.delete(id);
  }

  /** Answers for one voice session are recorded in order. */
  private enqueue(answer: DiscoveryVoiceAnswer): void {
    const link = this.links.get(answer.sessionId);
    if (!link || link.actorId !== answer.ownerId || link.briefId !== answer.briefId) return;
    const previous = this.chains.get(answer.sessionId) ?? Promise.resolve();
    const next = previous.then(() => this.record(answer.sessionId, link, answer.answer)).catch((error: unknown) => this.log("voice answer not recorded", error));
    this.chains.set(answer.sessionId, next);
    void next.then(() => { if (this.chains.get(answer.sessionId) === next) this.chains.delete(answer.sessionId); });
  }

  private async record(voiceSessionId: string, link: Link, raw: string): Promise<void> {
    const text = raw.trim().slice(0, SESSION_LIMITS.answerMax);
    if (!text) return;
    link.touched = this.now();
    let session: RespondentSession | null = null;
    for (let attempt = 0; attempt < 2 && !session; attempt++) {
      const current = await this.sessions.get(link.discoverySessionId, link.actorId);
      if (current.state !== "active") return;
      try {
        session = await this.sessions.answer(link.discoverySessionId, link.actorId, current.revision, text);
      } catch (error: unknown) {
        if (!(error instanceof DiscoveryError && error.code === "revision_conflict") || attempt === 1) throw error;
      }
    }
    if (!session) return;
    const port = this.getPort();
    port?.say(voiceSessionId, speakable(currentQuestion(session)));
    if (session.state !== "active") this.links.delete(voiceSessionId);
  }
}
