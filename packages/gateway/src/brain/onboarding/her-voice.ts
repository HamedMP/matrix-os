import type { BrainNotedChip } from "@matrix-os/contracts/brain";
import { BrainOnboardingConflict, type BrainOnboardingService } from "./session-repository.js";

/** The brief Her onboarding registers with WS-14's interview mode. */
export const HER_BRIEF_ID = "her-onboarding";

/** The slice of WS-14's VoiceInterviewPorts Her uses (same names and shapes). */
export interface HerVoicePorts {
  registerBrief(briefId: string): () => void;
  onInterviewAnswer(listener: (answer: { sessionId: string; ownerId: string; briefId: string; answer: string; source: "voice" | "typed" }) => void): () => void;
  say(sessionId: string, text: string): boolean;
  note(sessionId: string, note: { noteId: string; text: string; detail?: string }): boolean;
}

/**
 * Talks Her onboarding over WS-14's interview mode (spec O-1/O-2): each final answer (the owner's
 * "that's it", or typed text) becomes one onboarding turn, then Matrix says the next question and
 * shows each new Noted chip in the voice UI. Binds lazily, because the voice module starts after
 * Brain, and fails closed while voice is off. Only utterance text crosses; no source content.
 */
export class HerVoiceBridge {
  private bound: { ports: HerVoicePorts; release: () => void } | null = null;

  constructor(
    private readonly getPorts: () => HerVoicePorts | null,
    private readonly sessions: BrainOnboardingService,
    private readonly ownerIds: readonly string[],
  ) {}

  /** True when voice is up and Her's brief is registered. */
  ensure(): boolean {
    const ports = this.getPorts();
    if (!ports) return false;
    if (this.bound?.ports === ports) return true;
    this.bound?.release();
    const unregister = ports.registerBrief(HER_BRIEF_ID);
    const unlisten = ports.onInterviewAnswer((answer) => {
      if (answer.briefId !== HER_BRIEF_ID || !this.ownerIds.includes(answer.ownerId)) return;
      void this.onAnswer(ports, answer).catch((error: unknown) => {
        console.warn("[brain] Her voice answer failed:", error instanceof Error ? error.name : typeof error);
        ports.say(answer.sessionId, "Sorry, I didn't catch that. Could you say it again?");
      });
    });
    this.bound = { ports, release: () => { unlisten(); unregister(); } };
    return true;
  }

  private async onAnswer(ports: HerVoicePorts, answer: { sessionId: string; ownerId: string; answer: string }): Promise<void> {
    const text = answer.answer.trim().slice(0, 4000);
    if (!text) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = await this.sessions.get(answer.ownerId);
      if (!state) return;
      try {
        const next = await this.sessions.answerTurn(answer.ownerId, state.id, state.revision, text);
        const known = new Set(state.noted.map((chip) => chip.id));
        for (const chip of next.noted.filter((entry: BrainNotedChip) => !known.has(entry.id))) {
          ports.note(answer.sessionId, { noteId: chip.id, text: chip.label, ...(chip.detail ? { detail: chip.detail } : {}) });
        }
        const question = [...next.transcript].reverse().find((turn) => turn.role === "matrix")?.text;
        if (question) ports.say(answer.sessionId, question.slice(0, 500));
        return;
      } catch (error: unknown) {
        // A typed turn from another window raced this one: retry once on the fresh revision.
        if (!(error instanceof BrainOnboardingConflict) || attempt === 1) throw error;
      }
    }
  }

  close(): void {
    this.bound?.release();
    this.bound = null;
  }
}
