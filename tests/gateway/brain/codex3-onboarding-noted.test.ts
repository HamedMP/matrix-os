import { afterEach, expect, it, vi } from "vitest";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const sara = { id: "sara", kind: "person", label: "Sara", detail: "wife" };
const other = { ...sara, id: "other", label: "Other" };
let h: BrainHarness;
afterEach(async () => { await h?.close(); });

async function post(path: string, session?: { id: string; revision: number }, extra = {}) {
  return h.request(`/onboarding/${path}`, { method: "POST",
    body: session && JSON.stringify({ sessionId: session.id, baseRevision: session.revision, ...extra }) });
}

async function learned(complete = vi.fn(async () => "[]")) {
  h = await createBrainHarness({ watchVault: false, answer: {
    describe: async () => ({ available: true, label: "Test", allowsGoogleData: false }),
    complete,
  } });
  let session = (await (await post("start")).json()).session;
  session = (await (await post("answers", session, { text: "Hello" })).json()).session;
  session = (await (await post("noted", session, { noted: [sara] })).json()).session;
  return (await (await post("stage", session, { stage: "learned" })).json()).session;
}

it("refuses answers and Noted edits at the confirmed revision before calling AI", async () => {
  const complete = vi.fn(async () => "[]");
  const session = (await (await post("learned/confirm", await learned(complete))).json()).session;
  expect(session.stage).toBe("suggestions");
  complete.mockClear();
  expect((await post("answers", session, { text: "My wife Other" })).status).toBe(409);
  expect((await post("noted", session, { noted: [other] })).status).toBe(409);
  expect(complete).not.toHaveBeenCalled();
  expect((await (await h.request("/onboarding")).json()).session).toEqual(session);
});

it("retries person notes from the confirmation snapshot even if persisted chips change", async () => {
  const session = await learned();
  const vault = h.brain.runtime!.vault;
  const failWrite = vi.spyOn(vault, "write").mockRejectedValueOnce(new Error("disk unavailable"));
  const confirmed = await post("learned/confirm", session);
  expect(await confirmed.json()).toMatchObject({ notesFailed: 1, notesPending: true });
  failWrite.mockRestore();
  await h.db.updateTable("brain_onboarding_sessions").set({ noted: JSON.stringify([other]) }).where("id", "=", session.id).execute();
  expect(await (await post("learned/notes")).json()).toMatchObject({ people: 1, notesPending: false });
  expect((await vault.read("People/Sara.md")).content).toContain("- Relation: wife");
  await expect(vault.read("People/Other.md")).rejects.toMatchObject({ code: "not_found" });
});
