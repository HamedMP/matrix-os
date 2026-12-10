import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendCapture, BrainCaptureService, removeCapture } from "../../../packages/gateway/src/brain/capture-service.js";
import { BrainError } from "../../../packages/gateway/src/brain/errors.js";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Codex review: capture Undo keeps the owner's edits (P0-1)", () => {
  let h: BrainHarness;
  beforeEach(async () => { h = await createBrainHarness(); });
  afterEach(async () => { await h.close(); });

  it("removes only the exact block Brain appended", () => {
    const note = appendCapture("# Day\n", "abc", "09:00", "line one\nline two");
    expect(removeCapture(note, "abc", "line one\nline two")).toEqual({ content: "# Day\n\n## Captured today\n", removed: true });
    // Same timestamp and marker, different text: the owner's edit is not Brain's block.
    const edited = note.replace("line one", "line one, plus my own thought");
    expect(removeCapture(edited, "abc", "line one\nline two")).toEqual({ content: edited, removed: false });
    // A line the owner added inside the block.
    const grown = note.replace("  line two", "  my extra line\n  line two");
    expect(removeCapture(grown, "abc", "line one\nline two")).toEqual({ content: grown, removed: false });
  });

  it("answers 409 to Undo and keeps the text when the bullet's text was edited in place", async () => {
    const saved = await (await h.request("/captures", { method: "POST", body: json({ clientCaptureId: randomUUID(), text: "call the bank", localDate: "2026-12-08", localTime: "09:00" }) })).json();
    const path = join(h.home, "brain/Daily/2026-12-08.md");
    const edited = (await readFile(path, "utf8")).replace("- 09:00 call the bank", "- 09:00 call the bank about the mortgage rate, ask for Dana");
    await writeFile(path, edited);
    const undo = await h.request(`/captures/${saved.id}/undo`, { method: "POST" });
    expect(undo.status).toBe(409);
    expect(await readFile(path, "utf8")).toBe(edited);
  });

  it("undoes an untouched multiline capture that fits the byte limit", async () => {
    const text = Array.from({ length: 256 }, (_, line) => `task ${line}`).join("\r\n");
    const response = await h.request("/captures", { method: "POST", body: json({ clientCaptureId: randomUUID(), text, localDate: "2026-12-08", localTime: "09:00" }) });
    expect(response.ok).toBe(true);
    const saved = await response.json();
    const undo = await h.request(`/captures/${saved.id}/undo`, { method: "POST" });
    expect(undo.status).toBe(200);
    expect(await readFile(join(h.home, "brain/Daily/2026-12-08.md"), "utf8")).not.toContain("task ");
  });
});

describe("Codex review: capture quota is admitted before a row exists (P1-10)", () => {
  let h: BrainHarness;
  beforeEach(async () => { h = await createBrainHarness(); });
  afterEach(async () => { vi.restoreAllMocks(); await h.close(); });

  it("never inserts a row for a refused capture, and a replay does not use quota", async () => {
    const service = new BrainCaptureService({ db: h.db, vault: h.brain.runtime!.vault, ratePerMinute: 1 });
    const first = { clientCaptureId: randomUUID(), channel: "overlay" as const, text: "one", target: { kind: "daily" as const }, localDate: "2026-12-08", localTime: "09:00" };
    const saved = await service.capture(OWNER, first);
    const insert = vi.spyOn(h.db, "insertInto");
    const refused = service.capture(OWNER, { ...first, clientCaptureId: randomUUID(), text: "two" });
    await expect(refused).rejects.toBeInstanceOf(BrainError);
    await expect(refused).rejects.toMatchObject({ code: "capacity" });
    // A refused capture is never visible to a concurrent replay: no row was written at all.
    expect(insert).not.toHaveBeenCalled();
    expect(await service.count(OWNER)).toBe(1);
    // The replay of an admitted capture answers from its row while the owner is over quota.
    const replay = await service.capture(OWNER, first);
    expect(replay).toMatchObject({ id: saved.id, replayed: true, status: "saved" });
    expect(insert).not.toHaveBeenCalled();
    expect(await readFile(join(h.home, "brain/Daily/2026-12-08.md"), "utf8")).not.toContain("two");
  });
});
