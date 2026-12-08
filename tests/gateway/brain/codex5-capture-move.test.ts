import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createBrainHarness } from "./brain-test-support.js";

it("appends a pending capture at its moved destination without recreating the original", async () => {
  const h = await createBrainHarness({ watchVault: false });
  try {
    const vault = h.brain.runtime!.vault;
    const path = "Inbox/Original.md";
    const moved = "Projects/Moved.md";
    const note = await vault.write({ path, baseEtag: null, content: "Owner text." });
    const read = vault.read.bind(vault);
    vi.spyOn(vault, "read").mockImplementationOnce(async (resolvedPath) => {
      expect(resolvedPath).toBe(path);
      await vault.move(path, moved, note.etag);
      return read(resolvedPath);
    });
    const input = { clientCaptureId: randomUUID(), text: "Remember the train.", target: { kind: "note", path } };
    const capture = () => h.request("/captures", { method: "POST", body: JSON.stringify(input) });
    const saved = await (await capture()).json();
    expect(saved).toMatchObject({ status: "saved", targetPath: moved });
    expect((await read(saved.targetPath)).content).toContain(input.text);
    await expect(read(path)).rejects.toMatchObject({ code: "not_found" });
    expect(await (await capture()).json()).toMatchObject({ id: saved.id, replayed: true, targetPath: moved });
    expect((await read(moved)).content.split(input.text)).toHaveLength(2);
  } finally { await h.close(); }
});
