import { afterEach, expect, it } from "vitest";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

let h: BrainHarness;
afterEach(async () => { await h?.close(); });

const post = (path: string, body?: unknown) => h.request(`/onboarding/${path}`, { method: "POST",
  body: body === undefined ? undefined : JSON.stringify(body) });
const ref = (session: { id: string; revision: number }) => ({ sessionId: session.id, baseRevision: session.revision });

async function start() {
  h = await createBrainHarness({ watchVault: false });
  return (await (await post("start")).json()).session;
}

it("does not generate suggestion cards before Looks right or while the session is at hatch", async () => {
  const hello = await start();
  expect((await h.request("/onboarding/suggestions")).status).toBe(409);
  expect(await h.db.selectFrom("brain_suggestions").select("id").execute()).toEqual([]);
  const confirmed = await confirm(hello);
  expect((await post("stage", { ...ref(confirmed), stage: "hatch" })).status).toBe(200);
  expect((await h.request("/onboarding/suggestions")).status).toBe(409);
  expect(await h.db.selectFrom("brain_suggestions").select("id").execute()).toEqual([]);
});

async function confirm(hello: { id: string; revision: number }) {
  const life = (await (await post("stage", { ...ref(hello), stage: "life" })).json()).session;
  const learned = (await (await post("stage", { ...ref(life), stage: "learned" })).json()).session;
  return (await (await post("learned/confirm", ref(learned))).json()).session;
}

it("cannot accept, decline, or undo a card after completion even with its current revision", async () => {
  const confirmed = await confirm(await start());
  const { suggestions: [card] } = await (await h.request("/onboarding/suggestions")).json();
  const decision = (decision: string, baseRevision = card.revision) => post(`suggestions/${card.id}/decision`, { decision, baseRevision });
  const declined = await (await decision("not_now")).json();
  expect(declined.status).toBe("declined");
  expect((await post("complete", ref(confirmed))).status).toBe(200);
  for (const action of ["accept", "not_now", "undo"]) {
    expect((await decision(action, declined.revision)).status).toBe(409);
  }
  expect(await h.db.selectFrom("brain_suggestions").select(["status", "revision"]).where("id", "=", card.id).executeTakeFirst())
    .toEqual({ status: "declined", revision: declined.revision });
});
