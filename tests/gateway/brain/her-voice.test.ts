import { afterEach, describe, expect, it } from "vitest";
import { BrainOnboardingStateSchema } from "@matrix-os/contracts/brain";
import type { HerVoicePorts } from "../../../packages/gateway/src/brain/onboarding/her-voice.js";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";

function fakeVoice() {
  const briefs = new Set<string>();
  const listeners = new Set<Parameters<HerVoicePorts["onInterviewAnswer"]>[0]>();
  const said: string[] = [];
  const notes: Array<{ noteId: string; text: string; detail?: string }> = [];
  const ports: HerVoicePorts = {
    registerBrief: (id) => { briefs.add(id); return () => briefs.delete(id); },
    onInterviewAnswer: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    say: (_sessionId, text) => { said.push(text); return true; },
    note: (_sessionId, note) => { notes.push(note); return true; },
  };
  const answer = (ownerId: string, text: string, briefId = "her-onboarding") => {
    for (const listener of listeners) listener({ sessionId: "voice-1", ownerId, briefId, answer: text, source: "voice" });
  };
  return { ports, briefs, listeners, said, notes, answer };
}

async function until(check: () => boolean | Promise<boolean>, ms = 3_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (await check()) return true; await new Promise((done) => setTimeout(done, 25)); }
  return check();
}

describe("Her onboarding over WS-14 interview mode", () => {
  let h: BrainHarness;
  afterEach(async () => { await h.close(); });

  it("reports voice unavailable (typed-only) while the voice module is off", async () => {
    h = await createBrainHarness({ answer: null, voicePorts: () => null });
    expect(await (await h.request("/onboarding/voice")).json()).toEqual({ available: false, briefId: null });
  });

  it("registers Her's brief once, turns a final answer into a turn, notes new chips and asks the next question", async () => {
    const voice = fakeVoice();
    h = await createBrainHarness({ answer: null, voicePorts: () => voice.ports });
    expect(await (await h.request("/onboarding/voice")).json()).toEqual({ available: true, briefId: "her-onboarding" });
    await h.request("/onboarding/voice");
    expect([...voice.briefs]).toEqual(["her-onboarding"]);
    expect(voice.listeners.size).toBe(1);
    await h.request("/onboarding/start", { method: "POST" });
    voice.answer(OWNER, "My partner Sam and I live in Lisbon.");
    expect(await until(() => voice.said.length === 1)).toBe(true);
    expect(voice.notes.map((note) => note.text).sort()).toEqual(["Lisbon", "Sam"]);
    expect(voice.said[0]).toBe("What do you do for work?");
    const session = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding")).json()).session);
    expect(session.stage).toBe("life");
    expect(session.transcript.some((turn) => turn.role === "person" && turn.text.includes("Lisbon"))).toBe(true);
  });

  it("ignores other briefs and other owners", async () => {
    const voice = fakeVoice();
    h = await createBrainHarness({ answer: null, voicePorts: () => voice.ports });
    await h.request("/onboarding/voice");
    await h.request("/onboarding/start", { method: "POST" });
    voice.answer(OWNER, "My dog Rex.", "discover-programme");
    voice.answer("someone_else", "My dog Rex.");
    await new Promise((done) => setTimeout(done, 200));
    expect(voice.said).toEqual([]);
    const session = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding")).json()).session);
    expect(session.noted).toEqual([]);
  });
});
