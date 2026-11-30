import { useImperativeHandle, useRef, type ChangeEvent, type Ref } from "react";
import {
  CaptureUpdateAction, Excalidraw, MainMenu, convertToExcalidrawElements, hashElementsVersion,
  loadFromBlob, serializeAsJSON,
} from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI, ExcalidrawProps } from "@excalidraw/excalidraw/types";
import { currentElements, type BoardDraft, type BoardSession } from "./board-data";

const MAX_IMPORT_BYTES = 16_000_000;
const RasterTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export interface BoardEditorHandle { insertImage: () => void }

type BoardEditorProps = {
  ref?: Ref<BoardEditorHandle>;
  board: BoardSession;
  name: string;
  busy: boolean;
  shared?: boolean;
  onChange: (id: string, fingerprint: string, draft: BoardDraft) => void;
  onImport: (name: string, draft: BoardDraft) => void;
  onError: (message: string | null) => void;
};

function editableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest("input, textarea, [contenteditable=true]");
}

export function BoardEditor({ ref, board, name, busy, shared, onChange, onImport, onError }: BoardEditorProps) {
  const editor = useRef<ExcalidrawImperativeAPI | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({
    insertImage: () => editor.current?.setActiveTool({ type: "image", insertOnCanvasDirectly: true }),
  }), []);

  const captureChange: NonNullable<ExcalidrawProps["onChange"]> = (elements, state, files) => {
    // Excalidraw can publish the element before the decoded image file.
    if (elements.some((el) => el.type === "image" && !el.isDeleted && (!el.fileId || !files[el.fileId]))) return;
    onChange(board.id, `${hashElementsVersion(elements)}:${state.viewBackgroundColor}`, {
      elements, files, background: state.viewBackgroundColor,
    });
  };

  const addNote = () => {
    const api = editor.current;
    if (!api) return;
    const state = api.getAppState();
    const [note, label] = convertToExcalidrawElements([{
      type: "rectangle", x: state.width / (2 * state.zoom.value) - state.scrollX - 90,
      y: state.height / (2 * state.zoom.value) - state.scrollY - 60,
      width: 180, height: 120, backgroundColor: "#ffec99", fillStyle: "solid", roughness: 0,
      label: { text: "Note", fontSize: 18, textAlign: "left", verticalAlign: "top" },
    }]);
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), note, label],
      appState: { selectedElementIds: { [note.id]: true } },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  };

  const downloadEditable = () => {
    const api = editor.current;
    if (!api) return;
    const text = serializeAsJSON(api.getSceneElements(), api.getAppState(), api.getFiles(), "local");
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name.replace(/[\\/:*?"<>|]/g, "-")}.excalidraw`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const importEditable = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      onError("This board file is too large to open.");
      return;
    }
    try {
      const imported = await loadFromBlob(file, null, null);
      onImport(file.name.replace(/\.(excalidraw|json)$/i, ""), {
        elements: currentElements(imported.elements),
        files: imported.files ?? {},
        background: imported.appState.viewBackgroundColor,
      });
    } catch (cause) {
      console.warn("[whiteboard] import failed", cause instanceof Error ? cause.name : "UnknownError");
      onError("Could not open that board file.");
    }
  };

  const rejectUnsupportedImages = (transfer: DataTransfer | null) => {
    const images = [...(transfer?.files ?? [])].filter((file) => file.type.startsWith("image/"));
    const rejected = images.some((file) => !RasterTypes.has(file.type) || file.size > 20_000_000);
    if (rejected) onError("Choose a PNG, JPEG, WebP, or GIF image under 20 MB.");
    return rejected;
  };

  return <section
    className="wb-editor"
    aria-label="Whiteboard canvas"
    inert={busy}
    onPasteCapture={(event) => {
      if (!editableTarget(event.target) && rejectUnsupportedImages(event.clipboardData)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}
    onDropCapture={(event) => {
      if (rejectUnsupportedImages(event.dataTransfer)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}
  >
    <input ref={importInput} type="file" accept=".excalidraw,.json,application/json" hidden
      onChange={(event) => { void importEditable(event); }} />
    <Excalidraw
      excalidrawAPI={(api: ExcalidrawImperativeAPI) => { editor.current = api; }}
      initialData={board.initialData}
      name={name}
      viewModeEnabled={board.canEdit === false}
      onChange={captureChange}
      validateEmbeddable={false}
      UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, ...(shared ? { export: false, saveAsImage: false } : {}) } }}
    >
      <MainMenu>
        {!shared && <>
          <MainMenu.Item onSelect={() => importInput.current?.click()}>Import as new board</MainMenu.Item>
          <MainMenu.Item onSelect={downloadEditable}>Download editable board</MainMenu.Item>
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.Export />
        </>}
        {board.canEdit !== false && <MainMenu.Item onSelect={addNote}>Add sticky note</MainMenu.Item>}
        <MainMenu.DefaultItems.SearchMenu />
        <MainMenu.DefaultItems.CommandPalette />
        <MainMenu.DefaultItems.Help />
        {board.canEdit !== false && <MainMenu.DefaultItems.ChangeCanvasBackground />}
        <MainMenu.DefaultItems.ToggleTheme />
        {board.canEdit !== false && <MainMenu.DefaultItems.ClearCanvas />}
      </MainMenu>
    </Excalidraw>
  </section>;
}
