import { restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, FileId } from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData, BinaryFiles, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { fitImageToSave } from "./prepare-image";
import { legacyElements } from "./legacy-elements";
import { boardIndexFromRows } from "./whiteboard-model";

const BOARD_PAGE_SIZE = 100;
const FILE_PAGE_SIZE = 6;
export const MAX_BOARD_FILES = 32;
export const MAX_BOARD_ELEMENTS = 5000;
const MAX_REQUEST_BYTES = 940_000;
const MAX_ASSET_URL_LENGTH = 750_000;
const RASTER_IMAGE_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,[A-Za-z0-9+/]+={0,2}$/;

type Database = NonNullable<NonNullable<Window["MatrixOS"]>["db"]>;
type SceneDocument = {
  version: 2;
  elements: readonly ExcalidrawElement[];
  background: string;
};

export interface BoardDraft {
  elements: readonly ExcalidrawElement[];
  files: BinaryFiles;
  background: string;
}

export interface BoardSession {
  id: string;
  initialData: ExcalidrawInitialDataState;
  revision: string | null;
  persistedAssets: ReadonlySet<string>;
  canEdit?: boolean;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function currentElements(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] {
  return elements.filter((element) => !element.isDeleted);
}

function imageIds(elements: readonly ExcalidrawElement[]): FileId[] {
  return [...new Set(elements.flatMap((element) =>
    element.type === "image" && element.fileId && !element.isDeleted ? [element.fileId] : [],
  ))];
}

function decodeAsset(id: FileId, value: unknown): BinaryFileData {
  if (typeof value !== "string" || value.length > MAX_ASSET_URL_LENGTH) throw new Error("Image is unavailable");
  const mimeType = RASTER_IMAGE_URL.exec(value)?.[1];
  if (!mimeType) throw new Error("Image is unavailable");
  return {
    id, dataURL: value as BinaryFileData["dataURL"], mimeType: mimeType as BinaryFileData["mimeType"],
    created: Date.now(),
  };
}

export async function listBoards(db: Database, offset = 0) {
  const rows = await db.find("scenes", {
    columns: ["id", "name", "created_at", "updated_at"],
    orderBy: { updated_at: "desc", id: "desc" },
    limit: BOARD_PAGE_SIZE,
    offset,
  });
  return { boards: boardIndexFromRows(rows), hasMore: rows.length === BOARD_PAGE_SIZE };
}

export async function loadBoard(db: Database, id: string): Promise<BoardSession> {
  const row = await db.findOne("scenes", id);
  if (!row) throw new Error("This board could not be opened");
  const doc = object(typeof row.doc === "string" ? JSON.parse(row.doc) : row.doc);
  if (doc.version !== 2 && doc.version !== 1 && doc.version !== undefined) {
    throw new Error("This board requires a newer version of Whiteboard");
  }
  const elements = doc.version === 2
    ? restoreElements(Array.isArray(doc.elements) ? doc.elements : [], null, { repairBindings: true })
    : restoreElements(legacyElements(doc) as unknown as Parameters<typeof restoreElements>[0], null, { repairBindings: true });
  const files: BinaryFiles = Object.create(null);
  const ids = imageIds(elements);
  if (ids.length > MAX_BOARD_FILES) throw new Error("This board has too many images");
  for (let index = 0; index < ids.length; index += FILE_PAGE_SIZE) {
    const subset = ids.slice(index, index + FILE_PAGE_SIZE);
    const rows = await db.find("assets", {
      where: { board_id: id, file_id: { $in: subset } },
      columns: ["file_id", "data_url"],
      limit: FILE_PAGE_SIZE,
    });
    for (const fileId of subset) {
      const asset = rows.find((assetRow) => assetRow.file_id === fileId);
      files[fileId] = decodeAsset(fileId, asset?.data_url);
    }
  }
  const token = object(row.revision).token;
  return {
    id, revision: typeof token === "string" ? token : null,
    ...(typeof row.canEdit === "boolean" ? { canEdit: row.canEdit } : {}),
    initialData: {
      elements, files, scrollToContent: true,
      appState: { viewBackgroundColor: typeof doc.background === "string" ? doc.background : "#ffffff" },
    },
    persistedAssets: new Set(ids),
  };
}

export function newDocument(): SceneDocument {
  return { version: 2, elements: [], background: "#ffffff" };
}

export class BoardSaveError extends Error {
  constructor(readonly reason: "image" | "size" | "conflict" | "unavailable") {
    super({
      image: "Wait for the image to finish loading or remove it and try again.",
      size: "This edit is too large to save. Try inserting smaller images one at a time.",
      conflict: "This board changed in another window. Your edits are still here.",
      unavailable: "Could not save this board. Your edits are still here.",
    }[reason]);
  }
}

export async function saveBoard(
  db: Database, board: BoardSession, draft: BoardDraft,
  options: { createName?: string; revision?: string } = {},
): Promise<BoardSession> {
  if (!db.saveWhiteboardScene) throw new BoardSaveError("unavailable");
  const elements = currentElements(draft.elements);
  const ids = imageIds(elements);
  if (ids.length > MAX_BOARD_FILES || elements.length > MAX_BOARD_ELEMENTS) throw new BoardSaveError("size");
  const additions = ids.filter((id) => !board.persistedAssets.has(id));
  const revision = options.revision ?? crypto.randomUUID();
  const input = {
    id: board.id, expectedRevision: board.revision, revision, createName: options.createName,
    scene: { version: 2, elements: structuredClone(elements), background: draft.background },
  };
  const documentBytes = new TextEncoder().encode(JSON.stringify(input)).byteLength;
  const fileBudget = Math.min(MAX_ASSET_URL_LENGTH, Math.floor((MAX_REQUEST_BYTES - documentBytes - 8192) / Math.max(1, additions.length)));
  if (fileBudget < 1024) throw new BoardSaveError("size");
  const files: Array<{ id: FileId; dataUrl: string }> = [];
  // Decode one large file at a time to bound peak canvas memory.
  for (const id of additions) {
    const dataUrl = draft.files[id]?.dataURL;
    if (!dataUrl) throw new BoardSaveError("image");
    if (!RASTER_IMAGE_URL.test(dataUrl)) throw new BoardSaveError("image");
    try {
      files.push({ id, dataUrl: await fitImageToSave(dataUrl, fileBudget) });
    } catch (cause) {
      console.warn("[whiteboard] could not fit image to save", cause instanceof Error ? cause.name : "UnknownError");
      throw new BoardSaveError("size");
    }
  }
  const result = await db.saveWhiteboardScene({ ...input, files });
  if (result?.ok === false) throw new BoardSaveError("conflict");
  if (result?.ok !== true) throw new BoardSaveError("unavailable");
  return {
    ...board, revision, persistedAssets: new Set(ids),
    initialData: {
      ...board.initialData, elements: input.scene.elements, files: draft.files,
      appState: { ...board.initialData.appState, viewBackgroundColor: draft.background },
    },
  };
}
