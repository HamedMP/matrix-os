import { afterEach, describe, expect, it } from "vitest";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);
type Ref = { id: string; revision: number; stage: string };

describe("Codex r2 P1-8: Her's stage endpoints only make the moves the flow allows", () => {
  let h: BrainHarness;
  afterEach(async () => { await h.close(); });

  const start = async (): Promise<Ref> => (await (await h.request("/onboarding/start", { method: "POST" })).json()).session;
  const stage = (session: Ref, to: string) => h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: session.id, baseRevision: session.revision, stage: to }) });
  const move = async (session: Ref, to: string): Promise<Ref> => {
    const res = await stage(session, to);
    expect(res.status, `${session.stage} → ${to}`).toBe(200);
    return (await res.json()).session;
  };
  const complete = (session: Ref) => h.request("/onboarding/complete", { method: "POST", body: json({ sessionId: session.id, baseRevision: session.revision }) });
  const looksRight = async (session: Ref): Promise<Ref> => {
    const res = await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: session.id, baseRevision: session.revision }) });
    expect(res.status).toBe(200);
    return (await res.json()).session;
  };
  const current = async (): Promise<Ref> => (await (await h.request("/onboarding")).json()).session;

  it("refuses to skip ahead: a jump answers 409 with the unchanged session", async () => {
    h = await createBrainHarness({ answer: null });
    const hello = await start();
    for (const to of ["sources", "analysing", "learned", "suggestions", "hatch", "hello"]) {
      const res = await stage(hello, to);
      expect(res.status, `hello → ${to}`).toBe(409);
      expect((await res.json()).session).toMatchObject({ stage: "hello", revision: hello.revision });
    }
    const life = await move(hello, "life");
    for (const to of ["suggestions", "hatch", "analysing", "hello", "life"]) expect((await stage(life, to)).status, `life → ${to}`).toBe(409);
    expect(await current()).toMatchObject({ stage: "life", revision: life.revision });
  });

  it("leaves C5 only through Looks right", async () => {
    h = await createBrainHarness({ answer: null });
    const learned = await move(await move(await start(), "life"), "learned");
    for (const to of ["suggestions", "hatch"]) expect((await stage(learned, to)).status, `learned → ${to}`).toBe(409);
    expect((await complete(learned)).status).toBe(409);
    expect(await current()).toMatchObject({ stage: "learned", revision: learned.revision });
    expect((await looksRight(learned)).stage).toBe("suggestions");
  });

  it("completes only from suggestions or hatch", async () => {
    h = await createBrainHarness({ answer: null });
    let session = await start();
    expect((await complete(session)).status).toBe(409);
    session = await move(session, "life");
    expect((await complete(session)).status).toBe(409);
    session = await move(session, "sources");
    expect((await complete(session)).status).toBe(409);
    session = await move(session, "analysing");
    expect((await complete(session)).status).toBe(409);
    session = await move(session, "learned");
    expect(await current()).toMatchObject({ stage: "learned", revision: session.revision });
    session = await move(await looksRight(session), "hatch");
    const done = await complete(session);
    expect(done.status).toBe(200);
    expect((await done.json()).session.stage).toBe("done");
  });

  it("keeps every move the screens make: start, done talking, Back, Looks right, finish", async () => {
    h = await createBrainHarness({ answer: null });
    let session = await move(await start(), "life"); // C1 Start
    session = await move(session, "learned"); // C2 Done (no sources connected)
    session = await move(session, "life"); // C5 Back
    session = await move(session, "learned");
    session = await looksRight(session); // C5 Looks right
    session = await move(session, "learned"); // C6 Back
    session = await looksRight(session);
    expect((await complete(session)).status).toBe(200); // C6 Continue with nothing more to set up
  });

  it("walks the sources path and its Back moves", async () => {
    h = await createBrainHarness({ answer: null });
    let session = await move(await move(await start(), "life"), "sources");
    session = await move(session, "life");
    session = await move(session, "sources");
    session = await move(session, "learned"); // skip analysing: nothing was connected
    session = await move(session, "life");
    session = await move(session, "sources");
    session = await move(session, "analysing");
    session = await move(session, "learned");
    session = await move(await looksRight(session), "hatch");
    session = await move(session, "suggestions"); // C7 Back
    expect(session.stage).toBe("suggestions");
  });
});
