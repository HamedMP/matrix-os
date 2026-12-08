import { describe, expect, it } from "vitest";
import type { BrainAnswerPort } from "../../../packages/gateway/src/brain/ask/service.js";
import { testAllowance, createBrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Codex P1-13: one onboarding turn per session reaches the model at a time", () => {
  it("answers 409 to a concurrent turn before calling the model, and admits the next turn afterwards", async () => {
    let calls = 0;
    let release: (value: string) => void = () => undefined;
    const answer: BrainAnswerPort = {
      describe: async () => ({ available: true, label: "Matrix AI", allowsGoogleData: false }),
      complete: () => { calls++; return new Promise<string>((resolve) => { release = resolve; }); },
    };
    const h = await createBrainHarness({ answer, ports: { "lifecycle.freeOnboardingAllowance": testAllowance } });
    try {
      const started = (await (await h.request("/onboarding/start", { method: "POST" })).json()).session;
      const turn = (text: string, revision = started.revision) => h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: started.id, baseRevision: revision, text }) });
      const first = turn("My wife Sara and I live in Lisbon.");
      // Wait until the first turn is inside the model call.
      for (let i = 0; i < 200 && calls === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(calls).toBe(1);
      const second = await turn("I work at Finna.");
      expect(second.status).toBe(409);
      expect(calls).toBe(1);
      release(JSON.stringify({ noted: [{ kind: "pet", label: "Miso", detail: "cat" }] }));
      const done = await first;
      expect(done.status).toBe(200);
      const session = (await done.json()).session;
      expect(session.noted.map((chip: { label: string }) => chip.label)).toContain("Miso");
      // The slot is free again: the next turn reaches the model.
      const next = turn("We have a cat.", session.revision);
      for (let i = 0; i < 200 && calls === 1; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(calls).toBe(2);
      release("not json");
      // A model reply that cannot be read falls back to the local rules; the turn still succeeds.
      expect((await next).status).toBe(200);
    } finally {
      await h.close();
    }
  });

  it("frees the slot when a turn fails, and keeps local-rules sessions working", async () => {
    const h = await createBrainHarness({ answer: null });
    try {
      const started = (await (await h.request("/onboarding/start", { method: "POST" })).json()).session;
      const turn = (revision: number) => h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: started.id, baseRevision: revision, text: "My wife Sara and I live in Lisbon." }) });
      const [a, b] = await Promise.all([turn(started.revision), turn(started.revision)]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const session = (await (await h.request("/onboarding")).json()).session;
      expect((await turn(session.revision)).status).toBe(200);
    } finally {
      await h.close();
    }
  });
});
