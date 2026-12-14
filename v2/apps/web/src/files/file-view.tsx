import { viewerFor, type FileEntry } from "@mos/contracts";
import { StateMessage } from "@mos/ui/components/state-message";
import type { KeyboardEvent } from "react";

import { EntryIcon } from "./format";
import { StreamedView } from "./media-view";
import { TextDocument } from "./text-document";
import { OpenInDefaultApp, ViewerBar } from "./viewer-bar";

type FileViewProps = { readonly entry: FileEntry; readonly onClose: () => void };

const NoPreview = ({ entry, onClose }: FileViewProps) => (
  <>
    <ViewerBar entry={entry} onClose={onClose} />
    <div className="grid min-h-0 flex-1 place-items-center">
      <StateMessage
        icon={<EntryIcon entry={entry} />}
        title="No preview for this file"
        body="Matrix can't show this kind of file yet. Open it in the app your computer uses for it."
        action={<OpenInDefaultApp entry={entry} />}
      />
    </div>
  </>
);

export const FileView = ({ entry, onClose }: FileViewProps) => {
  const viewer = viewerFor(entry.mime);
  if (viewer === "markdown" || viewer === "html" || viewer === "text") {
    return <TextDocument entry={entry} kind={viewer} onClose={onClose} />;
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    onClose();
  };
  return (
    <div tabIndex={-1} autoFocus className="flex min-h-0 flex-1 flex-col outline-none" onKeyDown={onKeyDown}>
      {viewer === "other" ? (
        <NoPreview entry={entry} onClose={onClose} />
      ) : (
        <StreamedView entry={entry} onClose={onClose} />
      )}
    </div>
  );
};
