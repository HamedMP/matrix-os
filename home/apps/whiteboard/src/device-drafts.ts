import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import {
  MAX_WHITEBOARD_DRAFT_BYTES,
  MAX_WHITEBOARD_DRAFTS,
  WhiteboardDraftHeaderSchema,
  WhiteboardDraftRecordSchema,
  type WhiteboardDraftApi,
  type WhiteboardDraftHeader,
  type WhiteboardDraftInput,
  type WhiteboardDraftRecord,
} from "@matrix-os/contracts/whiteboard-drafts";
import { currentElements, MAX_BOARD_ELEMENTS, MAX_BOARD_FILES, type BoardDraft, type BoardSession } from "./board-data";

function validateDraftScene(value: BoardDraft & { version: number }) {
  if (value?.version !== 1 || !Array.isArray(value.elements) || value.elements.length > MAX_BOARD_ELEMENTS
    || !value.files || typeof value.files !== "object" || Array.isArray(value.files)
    || Object.keys(value.files).length > MAX_BOARD_FILES || typeof value.background !== "string" || value.background.length > 32) {
    throw new Error("Board exceeds device recovery limits");
  }
  for (const [id, file] of Object.entries(value.files)) {
    if (!file || file.id !== id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)
      || typeof file.dataURL !== "string" || !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(file.dataURL)) {
      throw new Error("Device draft image is invalid");
    }
  }
}

export async function listDeviceDrafts(api: WhiteboardDraftApi): Promise<WhiteboardDraftHeader[]> {
  const value = await api.request({ action: "list" }) as { drafts?: unknown };
  if (!Array.isArray(value?.drafts)) throw new Error("Draft list is unavailable");
  return value.drafts.slice(0, MAX_WHITEBOARD_DRAFTS).flatMap((draft: unknown) => {
    const result = WhiteboardDraftHeaderSchema.safeParse(draft);
    return result.success ? [result.data] : [];
  });
}

export function encodeDeviceDraft(
  header: Omit<WhiteboardDraftInput, "payload">, data: BoardDraft,
): WhiteboardDraftInput {
  const elements = currentElements(data.elements);
  const files: BinaryFiles = Object.create(null);
  for (const element of elements) {
    if (element.type === "image" && element.fileId && Object.hasOwn(data.files, element.fileId)) {
      files[element.fileId] = data.files[element.fileId];
    }
  }
  const scene = { version: 1, elements, files, background: data.background };
  validateDraftScene(scene);
  const payload = JSON.stringify(scene);
  if (new TextEncoder().encode(payload).byteLength > MAX_WHITEBOARD_DRAFT_BYTES) {
    throw new Error("Draft is too large for device recovery");
  }
  return { ...header, payload };
}

export async function readDeviceDraft(api: WhiteboardDraftApi, draftId: string): Promise<{
  record: WhiteboardDraftRecord;
  session: BoardSession;
  draft: BoardDraft;
}> {
  const response = await api.request({ action: "read", draftId }) as { draft?: unknown };
  const record = WhiteboardDraftRecordSchema.parse(response?.draft);
  const value: BoardDraft & { version: number } = JSON.parse(record.payload);
  validateDraftScene(value);
  const { restoreElements } = await import("@excalidraw/excalidraw");
  const elements = restoreElements(value.elements, null, { repairBindings: true });
  const files: BinaryFiles = Object.assign(Object.create(null), value.files);
  const draft = { elements, files, background: value.background };
  return {
    record,
    draft,
    session: {
      id: record.boardId,
      revision: record.baseRevision,
      initialData: { elements, files, appState: { viewBackgroundColor: value.background }, scrollToContent: true },
      persistedAssets: new Set(),
    },
  };
}
