import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceServerFrameSchema, type VoiceServerFrame, type VoiceServerEvent } from "@matrix-os/contracts/voice-session";
import { createVoiceSessionHost, MAX_SAY_CHARS, type InterviewAnswer } from "../../../../packages/gateway/src/voice/live/host.js";
import type { VoiceAdapterEmit, VoiceMediaAdapter } from "../../../../packages/gateway/src/voice/live/adapter.js";
import { createVoiceRuntime } from "../../../../packages/gateway/src/voice/live/runtime.js";

function scripted() {
  let emit: VoiceAdapterEmit = () => undefined;
  const said: string[] = [];
  const adapter: VoiceMediaAdapter = {
    id: "mock", audioLocality: "on_device", supportsSpeed: false, outputSampleRateHz: 16000,
    connect: async (options) => {
      emit = options.emit;
      return { sendAudio: vi.fn(), setCapture: vi.fn(), sendText: vi.fn(), interrupt: vi.fn(), close: vi.fn(), say: (text) => said.push(text) };
    },
  };
  return { adapter, said, emit: (event: VoiceServerEvent) => emit(event) };
}

async function interviewHost() {
  const frames: VoiceServerFrame[] = [];
  const answers: InterviewAnswer[] = [];
  const fake = scripted();
  const host = createVoiceSessionHost({
    sessionId: "vs_i", epoch: 1, ownerId: "owner", adapter: fake.adapter, onEnded: vi.fn(), log: () => undefined,
    socket: { send: (text) => frames.push(VoiceServerFrameSchema.parse(JSON.parse(text))), close: vi.fn(), bufferedAmount: () => 0 },
    interview: { briefId: "brief_life", onAnswer: (answer) => answers.push(answer) },
  });
  host.receive(JSON.stringify({ type: "start", turnMode: "hands_free", input: { codec: "pcm_s16le", sampleRateHz: 16000 } }));
  await vi.waitFor(() => expect(frames.some((frame) => frame.type === "ready")).toBe(true));
  return { host, frames, answers, fake };
}

afterEach(() => { vi.useRealTimers(); });

describe("interview mode (HR-2, HR-3)", () => {
  it("ends the answer on the owner's own that's-it, joining the turns before it", async () => {
    const { answers, fake, frames } = await interviewHost();
    fake.emit({ type: "transcript.final", turnId: "vturn_1", text: "I live with Sam, we split the chores." });
    expect(answers).toEqual([]);
    fake.emit({ type: "transcript.final", turnId: "vturn_2", text: "And I always forget birthdays, that's it." });
    expect(answers).toEqual([{ sessionId: "vs_i", ownerId: "owner", briefId: "brief_life", answer: "I live with Sam, we split the chores. And I always forget birthdays", source: "voice" }]);
    expect(frames.at(-1)).toMatchObject({ type: "state", state: "thinking" });
    expect(frames.find((frame) => frame.type === "ready")).toMatchObject({ audioLocality: "on_device" });
  });

  it("runs the closing-phrase grammar on the whole answer, so a phrase split across transcripts still ends it", async () => {
    const { answers, fake } = await interviewHost();
    fake.emit({ type: "transcript.final", turnId: "vturn_1", text: "I live with Sam." });
    fake.emit({ type: "transcript.final", turnId: "vturn_2", text: "And I always forget birthdays, that's" });
    expect(answers).toEqual([]);
    fake.emit({ type: "transcript.final", turnId: "vturn_3", text: "it." });
    expect(answers).toEqual([expect.objectContaining({ answer: "I live with Sam. And I always forget birthdays", source: "voice" })]);
    // The next answer starts clean.
    fake.emit({ type: "transcript.final", turnId: "vturn_4", text: "Mum is Farah, that's all" });
    expect(answers.map((answer) => answer.answer)).toEqual(["I live with Sam. And I always forget birthdays", "Mum is Farah"]);
  });

  it("does not end an answer on a closing phrase in the middle of a turn", async () => {
    const { answers, fake } = await interviewHost();
    fake.emit({ type: "transcript.final", turnId: "vturn_1", text: "That's it for the flat, and I also hate mornings" });
    expect(answers).toEqual([]);
    fake.emit({ type: "transcript.final", turnId: "vturn_2", text: "that's it" });
    expect(answers).toEqual([expect.objectContaining({ answer: "That's it for the flat, and I also hate mornings" })]);
  });

  it("bounds a long answer: reaching the transcript limit ends it", async () => {
    const { answers, fake } = await interviewHost();
    for (let index = 0; index < 4; index += 1) fake.emit({ type: "transcript.final", turnId: `vturn_${index}`, text: "x".repeat(3_000) });
    expect(answers).toHaveLength(1);
    expect(answers[0]!.answer.length).toBeLessThanOrEqual(8_000);
  });

  it("never ends an answer from model output", async () => {
    const { answers, fake } = await interviewHost();
    fake.emit({ type: "response.segment", responseId: "vresp_1", text: "Got it, that's it.", final: true });
    expect(answers).toEqual([]);
  });

  it("takes a typed answer in the same session when the mic is unavailable", async () => {
    const { host, answers } = await interviewHost();
    host.receive(JSON.stringify({ type: "text_input", text: "Mum is Farah" }));
    expect(answers).toEqual([expect.objectContaining({ answer: "Mum is Farah", source: "typed" })]);
  });

  it("speaks a bounded server-side line and emits Noted chips", async () => {
    const { host, fake, frames } = await interviewHost();
    expect(host.say("Mum isn't in your contacts by name. Who is she?")).toBe(true);
    expect(fake.said).toEqual(["Mum isn't in your contacts by name. Who is she?"]);
    expect(host.say("x".repeat(MAX_SAY_CHARS + 1))).toBe(false);
    expect(host.note({ noteId: "n_sam", text: "Sam", detail: "housemate" })).toBe(true);
    expect(frames.at(-1)).toMatchObject({ type: "noted", text: "Sam", detail: "housemate" });
  });

  it("keeps say, note and openForRespondent off every HTTP route", async () => {
    const runtime = createVoiceRuntime({ env: { NODE_ENV: "test", MATRIX_FLAGS: "all" }, getPrincipal: () => ({ userId: "owner", source: "dev-default" }) as never, isOwner: () => true });
    try {
      for (const path of ["/say", "/sessions/vs_x/say", "/note", "/respondents"]) {
        const response = await runtime.routes.request(path, { method: "POST", body: "{}" });
        expect(response.status, path).toBe(404);
      }
      expect(runtime.say("vs_unknown", "hello")).toBe(false);
      runtime.registerBrief("brief_life");
      const respondent = runtime.openForRespondent({ principalId: "owner", briefId: "brief_life" });
      expect(respondent).toMatchObject({ wsPath: "/ws/voice/session", epoch: 1 });
      expect(runtime.tickets.consume(respondent.ticket, "owner")).toMatchObject({ respondent: true, request: { mode: "interview", briefId: "brief_life" } });
      // Only the host-internal port makes a respondent grant; the owner's HTTP route never does.
      const created = await runtime.routes.request("/sessions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "interview", turnMode: "hands_free", surface: "web_desktop", briefId: "brief_life" }),
      });
      expect(created.status).toBe(201);
      const { ticket } = await created.json() as { ticket: string };
      expect(runtime.tickets.consume(ticket, "owner")).not.toHaveProperty("respondent");
    } finally { runtime.shutdown(); }
  });
});
