import { access, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);
async function exists(path: string) {
  try {
    await access(path);
    return true;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** A session at C5 with two Noted people. */
async function atLearned(h: BrainHarness) {
  let session = (await (await h.request("/onboarding/start", { method: "POST" })).json()).session;
  session = (await (await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: session.id, baseRevision: session.revision, text: "My wife Sara and I live in Lisbon. Leo Park is my best friend." }) })).json()).session;
  return (await (await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: session.id, baseRevision: session.revision, stage: "learned" }) })).json()).session;
}
const confirm = (h: BrainHarness, session: { id: string; revision: number }) =>
  h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: session.id, baseRevision: session.revision }) });
const retryNotes = (h: BrainHarness) => h.request("/onboarding/learned/notes", { method: "POST" });

describe("Codex r2 P1-7: a failed person-note write leaves Looks right recoverable", () => {
  it("answers 200 with the notes still pending, and the retry writes only the missing ones", async () => {
    const h = await createBrainHarness({ answer: null, watchVault: false });
    const people = join(h.home, "brain", "People");
    let readOnly = false;
    try {
      const learned = await atLearned(h);
      // The disk refuses new files under People/.
      await mkdir(people, { recursive: true });
      await chmod(people, 0o555);
      readOnly = true;
      const res = await confirm(h, learned);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.session.stage).toBe("suggestions");
      expect(body).toMatchObject({ people: 0, notesFailed: 2, notesPending: true });
      expect(await exists(join(people, "Sara.md"))).toBe(false);

      // Still failing: the retry says so again, and nothing is half-done.
      const again = await retryNotes(h);
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ people: 0, notesFailed: 2, notesPending: true });

      // The disk works again; meanwhile the owner wrote Leo's note by hand.
      await chmod(people, 0o755);
      readOnly = false;
      await writeFile(join(people, "Leo Park.md"), "# Leo\n\nmine\n");
      const retried = await retryNotes(h);
      expect(retried.status).toBe(200);
      expect(await retried.json()).toEqual({ people: 1, notesFailed: 0, notesPending: false });
      expect(await readFile(join(people, "Sara.md"), "utf8")).toContain("- Relation: wife");
      expect(await readFile(join(people, "Leo Park.md"), "utf8")).toBe("# Leo\n\nmine\n");

      // Replaying it is harmless: nothing is missing, nothing is overwritten.
      expect(await (await retryNotes(h)).json()).toEqual({ people: 0, notesFailed: 0, notesPending: false });
      expect((await (await h.request("/onboarding")).json()).session).toMatchObject({ stage: "suggestions", revision: body.session.revision });
    } finally {
      try {
        if (readOnly) await chmod(people, 0o755);
      } finally {
        await h.close();
      }
    }
  });

  it("reports a clean Looks right as nothing pending", async () => {
    const h = await createBrainHarness({ answer: null, watchVault: false });
    try {
      const body = await (await confirm(h, await atLearned(h))).json();
      expect(body).toMatchObject({ people: 2, notesFailed: 0, notesPending: false });
    } finally {
      await h.close();
    }
  });

  it("writes no notes before Looks right, and still works after the session is finished", async () => {
    const h = await createBrainHarness({ answer: null, watchVault: false });
    const people = join(h.home, "brain", "People");
    let readOnly = false;
    try {
      expect((await retryNotes(h)).status).toBe(404);
      const learned = await atLearned(h);
      const early = await retryNotes(h);
      expect(early.status).toBe(409);
      expect(await exists(join(people, "Sara.md"))).toBe(false);

      await mkdir(people, { recursive: true });
      await chmod(people, 0o555);
      readOnly = true;
      const moved = (await (await confirm(h, learned)).json()).session;
      expect((await h.request("/onboarding/complete", { method: "POST", body: json({ sessionId: moved.id, baseRevision: moved.revision }) })).status).toBe(200);
      await chmod(people, 0o755);
      readOnly = false;
      expect(await (await retryNotes(h)).json()).toEqual({ people: 2, notesFailed: 0, notesPending: false });
    } finally {
      try {
        if (readOnly) await chmod(people, 0o755);
      } finally {
        await h.close();
      }
    }
  });

  it("answers 503 for the retry when brain_her is off", async () => {
    const h = await createBrainHarness({ answer: null, watchVault: false });
    try {
      h.flags.set(false);
      expect((await retryNotes(h)).status).toBe(503);
    } finally {
      await h.close();
    }
  });
});
