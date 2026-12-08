import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRAIN_NOTE_MAX_BYTES } from "@matrix-os/contracts/brain";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

describe("Codex round 2: every supported note fits the save request (P2)", () => {
  let h: BrainHarness;
  beforeEach(async () => { h = await createBrainHarness(); });
  afterEach(async () => { await h.close(); });
  const put = (path: string, content: string) => {
    const body = JSON.stringify({ path, content, baseEtag: null });
    return h.request("/notes", { method: "PUT", body, headers: { "content-length": String(Buffer.byteLength(body)) } });
  };

  it("saves a 1 MiB note made of newlines, quotes and backslashes", async () => {
    const content = "\"\\\n\n".repeat(BRAIN_NOTE_MAX_BYTES / 4);
    expect(Buffer.byteLength(content)).toBe(BRAIN_NOTE_MAX_BYTES);
    expect(Buffer.byteLength(JSON.stringify(content))).toBeGreaterThan(2 * BRAIN_NOTE_MAX_BYTES);
    const res = await put("Inbox/Escaped.md", content);
    expect(res.status).toBe(200);
    expect(await readFile(join(h.home, "brain/Inbox/Escaped.md"), "utf8")).toBe(content);
  });

  it("still refuses a note one byte over the 1 MiB content limit", async () => {
    const res = await put("Inbox/Big.md", "a".repeat(BRAIN_NOTE_MAX_BYTES + 1));
    expect(res.status).toBeGreaterThanOrEqual(400);
    await expect(readFile(join(h.home, "brain/Inbox/Big.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
