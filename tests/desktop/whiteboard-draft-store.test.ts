import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { NativeAppBridge } from "@desktop/main/embeds/native-app-bridge";
import { createNativeWhiteboardDraftStore } from "@desktop/main/embeds/whiteboard-draft-store";

const draftId = "00000000-0000-4000-8000-000000000001";
const boardId = "00000000-0000-4000-8000-000000000002";

it("keeps Electron drafts across app registrations without exposing them to other apps or accounts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "matrix-whiteboard-native-test-"));
  try {
    let generation = 0;
    let scope = "a".repeat(64);
    const store = createNativeWhiteboardDraftStore(directory);
    const bridge = new NativeAppBridge({
      authGeneration: () => generation, generate: vi.fn(), aiRequest: vi.fn(),
      request: vi.fn(), gatewayRequest: vi.fn(), gatewayOrigin: () => "https://gateway.test",
      whiteboardDraftRequest: (request) => store(scope, request),
    });
    const first = { id: 1, url: "https://gateway.test/apps/whiteboard/" };
    const second = { id: 2, url: first.url };
    const notes = { id: 3, url: "https://gateway.test/apps/notes/" };
    bridge.register(1, "whiteboard");
    bridge.register(3, "notes");
    const draft = { draftId, boardId, baseRevision: null, revision: "first", name: "Original", payload: '{"image":true}' };
    await expect(bridge.whiteboardDraft(first, { action: "put", draft })).resolves.toEqual({ ok: true });
    await expect(bridge.whiteboardDraft(notes, { action: "read", draftId })).rejects.toThrow("not authorized");
    bridge.unregister(1);
    bridge.register(2, "whiteboard");
    await expect(bridge.whiteboardDraft(second, { action: "put", draft: { ...draft, revision: "new" } })).resolves.toEqual({ ok: true });
    await expect(bridge.whiteboardDraft(second, { action: "remove", draftId, revision: "first" })).resolves.toEqual({ ok: false });
    await expect(bridge.whiteboardDraft(second, { action: "read", draftId })).resolves.toMatchObject({
      draft: { ...draft, revision: "new" },
    });
    generation++;
    scope = "b".repeat(64);
    await expect(bridge.whiteboardDraft(second, { action: "list" })).rejects.toThrow("not authorized");
    bridge.register(2, "whiteboard");
    await expect(bridge.whiteboardDraft(second, { action: "list" })).resolves.toEqual({ drafts: [] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
