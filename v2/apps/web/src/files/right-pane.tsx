import type { FileEntry } from "@mos/contracts";
import { ResizeHandle } from "@mos/ui/components/resize-handle";
import { useState } from "react";

import { EditorGroups } from "./editor-groups";
import { PreviewPane } from "./preview-pane";
import { editorWidthLimits, previewWidthLimits, setEditorWidth, setPreviewWidth, useFilesPrefs } from "./view-state";

const minEditor = 380;

type RightPaneProps = {
  readonly folder: FileEntry;
  readonly selected: FileEntry | undefined;
  readonly summary: string | undefined;
  readonly editors: readonly string[];
  readonly previewing: boolean;
  readonly onCloseEditor: (path: string) => void;
  readonly onOpen: (entry: FileEntry) => void;
  readonly onOpenInTab?: (entry: FileEntry) => void;
};

export const RightPane = (props: RightPaneProps) => {
  const { folder, selected, summary, editors, previewing, onCloseEditor, onOpen, onOpenInTab } = props;
  const prefs = useFilesPrefs();
  const [dragging, setDragging] = useState<number | null>(null);
  const editing = editors.length > 0;
  if (!editing && !(prefs.preview && previewing)) return null;
  const limits = editing ? editorWidthLimits : previewWidthLimits;
  const stored = editing ? Math.max(prefs.editorWidth, editors.length * minEditor) : prefs.previewWidth;
  const width = dragging ?? stored;
  const commit = editing ? setEditorWidth : setPreviewWidth;

  return (
    <div
      className={editing ? "relative flex min-w-0 shrink" : "relative hidden shrink-0 @3xl/browser:flex"}
      style={{ width: editing ? `min(${width}px, calc(100% - 240px))` : width }}
    >
      <div className="absolute inset-y-0 -left-1 z-10 flex">
        <ResizeHandle
          label={editing ? "Resize editors" : "Resize preview"}
          side="end"
          value={width}
          min={limits.min}
          max={limits.max}
          onPreview={setDragging}
          onCommit={(next) => {
            setDragging(null);
            commit(next);
          }}
          onReset={() => commit(limits.initial)}
        />
      </div>
      {editing ? (
        <div className="flex min-h-0 min-w-0 flex-1 border-l border-border">
          <EditorGroups paths={editors} onClose={onCloseEditor} {...(onOpenInTab ? { onOpenInTab } : {})} />
        </div>
      ) : (
        <PreviewPane
          key={selected?.path ?? folder.path}
          subject={selected ?? folder}
          {...(selected || summary === undefined ? {} : { summary })}
          opensInTab={false}
          onOpen={onOpen}
        />
      )}
    </div>
  );
};
