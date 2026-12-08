import { expect, it } from "vitest";
import { createBrainHarness } from "./brain-test-support.js";

it("resumes the completed Her session until the owner starts a new one", async () => {
  const h = await createBrainHarness({ watchVault: false });
  try {
    const resume = async () => (await (await h.request("/onboarding")).json()).session;
    const post = async (path: string, body?: unknown) => {
      const response = await h.request(`/onboarding/${path}`, { method: "POST", body: JSON.stringify(body) });
      expect(response.status).toBe(200);
      return (await response.json()).session;
    };
    expect(await resume()).toBeNull();
    const hello = await post("start");
    const life = await post("answers", { sessionId: hello.id, baseRevision: hello.revision, text: "I like trains." });
    const learned = await post("stage", { sessionId: hello.id, baseRevision: life.revision, stage: "learned" });
    const confirmed = await post("learned/confirm", { sessionId: hello.id, baseRevision: learned.revision });
    const done = await post("complete", { sessionId: hello.id, baseRevision: confirmed.revision });
    expect(done.stage).toBe("done");
    expect(await resume()).toEqual(done);
    expect((await h.request("/onboarding/suggestions")).status).toBe(404);
    const next = await post("start");
    expect(next.id).not.toBe(hello.id);
    expect(await resume()).toEqual(next);
  } finally { await h.close(); }
});
