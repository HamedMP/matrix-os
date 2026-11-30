import { expect, it, vi } from "vitest";
import { encodeDeviceDraft } from "../../home/apps/whiteboard/src/device-drafts";
import { saveBoard, type BoardDraft, type BoardSession } from "../../home/apps/whiteboard/src/board-data";

vi.mock("@excalidraw/excalidraw", () => ({}));

const header = {
  draftId: "2a8a2b1b-e30e-4ed2-abe7-74dd9898d897", boardId: "ad5b31c8-4e79-414d-8513-c7191dcab756",
  name: "Board", baseRevision: null, revision: "draft-1",
};

it("declines to mark a board as saved locally if its element count makes it unrecoverable", () => {
  const elements = Array.from({ length: 5001 }, (_, index) => ({ id: String(index), type: "rectangle", isDeleted: false }));
  const board = { elements, files: {}, background: "#ffffff" } as unknown as BoardDraft;
  expect(() => encodeDeviceDraft(header, board)).toThrow();
});

it("declines to mark a board as saved locally if its image count makes it unrecoverable", () => {
  const elements = Array.from({ length: 33 }, (_, index) => ({ id: String(index), type: "image", fileId: `file-${index}` }));
  const files = Object.fromEntries(elements.map(({ fileId }) => [fileId, { id: fileId, dataURL: "data:image/png;base64,iVBORw0KGgo=" }]));
  const board = { elements, files, background: "#ffffff" } as unknown as BoardDraft;
  expect(() => encodeDeviceDraft(header, board)).toThrow();
});

it("keeps the committed merge base independent of later editor mutations", async () => {
  const element = { id: "shape", type: "rectangle", x: 10, isDeleted: false };
  const draft = { elements: [element], files: {}, background: "#ffffff" } as unknown as BoardDraft;
  const session: BoardSession = { id: header.boardId, revision: "before", persistedAssets: new Set(), initialData: {} };
  const bridge = { saveWhiteboardScene: vi.fn().mockResolvedValue({ ok: true }) } as unknown as Parameters<typeof saveBoard>[0];
  const saved = await saveBoard(bridge, session, draft, { revision: "committed" });
  element.x = 200;
  expect(saved.initialData.elements?.[0]).toMatchObject({ id: "shape", x: 10 });
});
