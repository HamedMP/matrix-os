import { viewerFor, type FileEntry } from "@mos/contracts";
import { StateMessage } from "@mos/ui/components/state-message";
import type { KeyboardEvent } from "react";

import { delimiterFor } from "./csv";
import type { DocumentKind } from "./document-body";
import { EntryIcon } from "./format";
import { computerOf } from "./paths";
import { StreamedView } from "./media-view";
import { TextDocument } from "./text-document";
import { useFiles } from "./use-files";
import { isDefaultAppKey, OpenInDefaultApp, ViewerBar, type ViewerLayout } from "./viewer-bar";

type FileViewProps = {
  readonly entry: FileEntry;
  readonly layout?: ViewerLayout;
  readonly onClose: () => void;
  readonly onReveal?: () => void;
};

const documentKind = (entry: FileEntry): DocumentKind | undefined => {
  if (delimiterFor(entry.mime) !== undefined) return "table";
  const viewer = viewerFor(entry.mime);
  if (viewer === "markdown" || viewer === "html" || viewer === "text") return viewer;
  return undefined;
};

export const FileView = ({ entry, layout = "inline", onClose, onReveal }: FileViewProps) => {
  const files = useFiles();
  const shared = { entry, layout, onClose, ...(onReveal ? { onReveal } : {}) };
  const kind = documentKind(entry);
  const onSystemKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const reveal = onReveal && event.altKey && (event.metaKey || event.ctrlKey) && event.code === "KeyR";
    if (!reveal && !isDefaultAppKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (reveal) onReveal();
    else void files.openWithSystem({ path: entry.path });
  };
  if (kind !== undefined) {
    return (
      <div className="contents" onKeyDown={onSystemKey}>
        <TextDocument {...shared} kind={kind} />
      </div>
    );
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || layout !== "inline") return onSystemKey(event);
    event.preventDefault();
    onClose();
  };
  return (
    <div tabIndex={-1} autoFocus className="flex min-h-0 flex-1 flex-col outline-none" onKeyDown={onKeyDown}>
      {viewerFor(entry.mime) === "other" ? (
        <>
          <ViewerBar {...shared} />
          <div className="grid min-h-0 flex-1 place-items-center">
            <StateMessage
              icon={<EntryIcon entry={entry} />}
              title="No preview for this file"
              body={
                computerOf(entry.path)
                  ? "Save a copy from the folder to open it on this computer."
                  : "Matrix can’t show this kind of file yet. Open it in the app your computer uses for it."
              }
              action={<OpenInDefaultApp entry={entry} />}
            />
          </div>
        </>
      ) : (
        <StreamedView {...shared} />
      )}
    </div>
  );
};
