import { Suspense } from "react";
import { Button, Dialog } from "../../design/primitives";
import { FilePreview, type PreviewSelection } from "./FilePreviewPane";

export function FileQuickLook({ selection, onClose, onOpen }: {
  selection: PreviewSelection;
  onClose: () => void;
  onOpen: () => void;
}) {
  return (
    <Dialog open onClose={onClose} title="Quick Look" width={680} placement="center">
      <div className="flex h-[min(520px,80vh)] flex-col overflow-hidden rounded-xl">
        <header className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] p-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-medium">{selection.entry.name}</h2>
            <p className="truncate text-xs text-[var(--text-tertiary)]">{selection.path}</p>
          </div>
          <Button onClick={onOpen}>Open</Button>
          <Button variant="ghost" aria-label="Close Quick Look" onClick={onClose}>Close</Button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col">
          <Suspense fallback={<p className="p-4 text-sm">Loading preview…</p>}>
            <FilePreview path={selection.path} entry={selection.entry} />
          </Suspense>
        </div>
      </div>
    </Dialog>
  );
}
