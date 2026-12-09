import { describe, expect, it } from "vitest";
import type { VoiceServerFrame } from "@matrix-os/contracts/voice-session";
import { INITIAL_TALK_STATE, reduceTalk, talkPhaseLabel, type TalkState } from "../../../packages/ui/src/voice/talk-model";
import { createBargeInDetector } from "../../../packages/ui/src/voice/barge-in";
import { PreRollBuffer, floatToPcm16, pcm16ToFloat } from "../../../packages/ui/src/voice/pcm";
import { forAll } from "../matrix-agent/property";

function opened(epoch = 2): TalkState {
  return reduceTalk(reduceTalk(INITIAL_TALK_STATE, { type: "open", turnMode: "hands_free" }), { type: "session", sessionId: "vs_a", epoch });
}

describe("reduceTalk", () => {
  it("paints connecting on open, then listening on ready", () => {
    const state = opened();
    expect(state.phase).toBe("connecting");
    expect(talkPhaseLabel(state)).toBe("Connecting…");
    const ready = reduceTalk(state, { type: "frame", frame: { type: "ready", epoch: 2, seq: 1, sessionId: "vs_a", persona: "sage", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 } });
    expect(ready).toMatchObject({ phase: "listening", persona: "sage" });
  });

  it("shows why talk failed even when speech was buffered before ready", () => {
    const buffering = reduceTalk(opened(), { type: "buffering", value: true });
    const failed = reduceTalk(buffering, { type: "fail", error: { code: "provider_unavailable", message: "Voice couldn't connect. Try again.", retryable: true } });
    expect(failed.bufferingBeforeReady).toBe(false);
    expect(talkPhaseLabel(failed)).toBe("Voice couldn't connect. Try again.");
  });

  it("drops frames from an older epoch and replayed seqs", () => {
    const state = opened(2);
    const stale = reduceTalk(state, { type: "frame", frame: { type: "state", epoch: 1, seq: 9, state: "speaking" } });
    expect(stale).toBe(state);
    const first = reduceTalk(state, { type: "frame", frame: { type: "state", epoch: 2, seq: 5, state: "thinking" } });
    expect(reduceTalk(first, { type: "frame", frame: { type: "state", epoch: 2, seq: 5, state: "speaking" } })).toBe(first);
  });

  it("replaces provisional captions with the final one and keeps the last 200", () => {
    let state = opened();
    state = reduceTalk(state, { type: "frame", frame: { type: "transcript.provisional", epoch: 2, seq: 1, turnId: "vturn_1", text: "plan my" } });
    state = reduceTalk(state, { type: "frame", frame: { type: "transcript.final", epoch: 2, seq: 2, turnId: "vturn_1", text: "plan my week" } });
    expect(state.captions).toEqual([{ id: "vturn_1", who: "you", text: "plan my week", provisional: false }]);
    for (let index = 0; index < 250; index += 1) {
      state = reduceTalk(state, { type: "frame", frame: { type: "transcript.final", epoch: 2, seq: 3 + index, turnId: `vturn_x${index}`, text: `t${index}` } });
    }
    expect(state.captions).toHaveLength(200);
    expect(state.captions.at(-1)?.text).toBe("t249");
  });

  it("never mutates its input and keeps seq monotonic for any frame sequence", () => {
    const kinds = ["state", "transcript.provisional", "transcript.final", "response.segment", "interrupted"] as const;
    forAll(200, (g) => {
      let state = opened(3);
      for (let step = 0; step < 40; step += 1) {
        const kind = g.pick(kinds);
        const epoch = g.pick([2, 3, 3, 3]);
        const seq = g.int(0, 60);
        const frame: VoiceServerFrame = kind === "state" ? { type: "state", epoch, seq, state: g.pick(["listening", "thinking", "speaking"] as const) }
          : kind === "interrupted" ? { type: "interrupted", epoch, seq, responseId: "vresp_1" }
          : kind === "response.segment" ? { type: "response.segment", epoch, seq, responseId: `vresp_${g.int(1, 3)}`, text: "x", final: g.bool() }
          : { type: kind, epoch, seq, turnId: `vturn_${g.int(1, 3)}`, text: "word" };
        const frozen = JSON.stringify(state);
        const next = reduceTalk(state, { type: "frame", frame });
        expect(JSON.stringify(state)).toBe(frozen);
        expect(next.lastSeq).toBeGreaterThanOrEqual(state.lastSeq);
        if (epoch !== 3) expect(next).toBe(state);
        state = next;
      }
    });
  });

  it("shows reconnecting after a lost heartbeat and offline after 5 s", () => {
    const ready = reduceTalk(opened(), { type: "frame", frame: { type: "state", epoch: 2, seq: 1, state: "listening" } });
    expect(reduceTalk(ready, { type: "heartbeat", status: "reconnecting" }).phase).toBe("reconnecting");
    const offline = reduceTalk(ready, { type: "heartbeat", status: "offline" });
    expect(talkPhaseLabel(offline)).toBe("Offline");
    expect(reduceTalk(offline, { type: "heartbeat", status: "ok" }).phase).toBe("listening");
  });
});

describe("PreRollBuffer", () => {
  it("keeps audio in order, drops the oldest past 3 s, and drains once", () => {
    const buffer = new PreRollBuffer(96_000);
    for (let index = 0; index < 40; index += 1) buffer.push(new Uint8Array(3_200).fill(index));
    const kept = buffer.drain();
    expect(kept.reduce((total, chunk) => total + chunk.length, 0)).toBeLessThanOrEqual(96_000);
    expect(kept.map((chunk) => chunk[0])).toEqual(Array.from({ length: 30 }, (_, index) => index + 10));
    expect(buffer.droppedBytes).toBe(10 * 3_200);
    expect(buffer.drain()).toEqual([]);
  });
});

describe("pcm", () => {
  it("downsamples 48 kHz floats to 16 kHz PCM16 and back", () => {
    const input = new Float32Array(4800).fill(0.5);
    const pcm = floatToPcm16(input, 48_000);
    expect(pcm.length).toBe(1600 * 2);
    expect(pcm16ToFloat(pcm)[10]).toBeCloseTo(0.5, 3);
  });
});

describe("barge-in VAD", () => {
  it("fires once after 120 ms of voiced input during a reply, never for a cough", () => {
    const vad = createBargeInDetector();
    expect(vad.feed(0.2, 40, true)).toBe(false);
    expect(vad.feed(0.01, 40, true)).toBe(false); // the cough ends
    expect([vad.feed(0.2, 40, true), vad.feed(0.2, 40, true), vad.feed(0.2, 40, true), vad.feed(0.2, 40, true)]).toEqual([false, false, true, false]);
    expect(vad.feed(0.2, 400, false)).toBe(false);
  });
});
