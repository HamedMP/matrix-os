import { filesLimits, type FileEntry } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { SaveAll } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { DiscardDialog } from "./discard-dialog";
import { DocumentBody, type DocumentKind, type DocumentMode } from "./document-body";
import { cancelClose, clearDraft, useCloseRequested } from "./drafts";
import { LoadingState } from "./loading";
import { errorText, FileProblem } from "./problem";
import { useAutosave } from "./use-autosave";
import { useTextFile, type TextFile } from "./use-text-file";
import { toggleAutosave, useFilesPrefs } from "./view-state";
import { ViewerBar, type ViewerLayout } from "./viewer-bar";

const modes: Readonly<Record<DocumentKind, readonly { value: DocumentMode; label: string }[]>> = {
  markdown: [
    { value: "edit", label: "Edit" },
    { value: "source", label: "Source" },
    { value: "read", label: "Preview" },
  ],
  html: [
    { value: "read", label: "Page" },
    { value: "edit", label: "Source" },
  ],
  table: [
    { value: "read", label: "Table" },
    { value: "edit", label: "Edit" },
  ],
  text: [],
};

const firstMode = (kind: DocumentKind): DocumentMode => (kind === "text" || kind === "markdown" ? "edit" : "read");

const SaveProblem = ({ file }: { readonly file: TextFile }) =>
  file.status.state === "error" ? (
    <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-border bg-muted px-3 py-2 text-small">
      <span className="min-w-0 flex-1">{errorText(file.status.code)}</span>
      {file.status.code === "conflict" ? (
        <>
          <Button onClick={file.reload}>Reload from disk</Button>
          <Button variant="ghost" onClick={() => void file.overwrite()}>
            Keep my version
          </Button>
        </>
      ) : (
        <Button onClick={() => void file.save()}>Try again</Button>
      )}
    </div>
  ) : null;

const typingIn = (target: EventTarget) =>
  target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);

type TextDocumentProps = {
  readonly entry: FileEntry;
  readonly kind: DocumentKind;
  readonly layout: ViewerLayout;
  readonly onClose: () => void;
  readonly onReveal?: () => void;
};

export const TextDocument = ({ entry, kind, layout, onClose, onReveal }: TextDocumentProps) => {
  const file = useTextFile(entry);
  const prefs = useFilesPrefs();
  const editable = entry.size <= filesLimits.editableBytes;
  useAutosave(file, prefs.autosave && editable);
  const [mode, setMode] = useState<DocumentMode>(() => firstMode(kind));
  const [asking, setAsking] = useState(false);
  const requested = useCloseRequested(entry.path);
  const [allowScripts, setAllowScripts] = useState(false);
  const saving = file.status.state === "saving";
  const bar = { entry, layout, ...(onReveal ? { onReveal } : {}) };

  const requestClose = () => {
    if (file.dirty) setAsking(true);
    else onClose();
  };
  const stopAsking = () => {
    setAsking(false);
    cancelClose();
  };

  if (file.loading) return file.slow ? <LoadingState /> : null;
  if (file.problem !== null) {
    return (
      <>
        <ViewerBar {...bar} onClose={onClose} />
        <FileProblem code={file.problem} subject="file" onRetry={file.retry} />
      </>
    );
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (file.dirty && !saving) void file.save();
    } else if (event.key === "Escape" && layout === "inline" && !typingIn(event.target)) {
      event.preventDefault();
      requestClose();
    }
  };

  const shown: DocumentMode = editable ? mode : "read";
  const segments = modes[kind];

  return (
    <div tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none" onKeyDown={onKeyDown}>
      <ViewerBar {...bar} dirty={file.dirty} onClose={requestClose}>
        {kind === "html" && shown === "read" ? (
          <Button variant={allowScripts ? "secondary" : "ghost"} onClick={() => setAllowScripts(!allowScripts)}>
            {allowScripts ? "Turn scripts off" : "Allow scripts"}
          </Button>
        ) : null}
        {file.dirty || saving ? (
          <Button variant="primary" disabled={saving} onClick={() => void file.save()}>
            {saving ? "Saving…" : "Save ⌘S"}
          </Button>
        ) : null}
        {editable ? (
          <IconButton
            size="sm"
            label={prefs.autosave ? "Autosave is on" : "Autosave is off"}
            icon={<SaveAll />}
            active={prefs.autosave}
            onClick={toggleAutosave}
          />
        ) : null}
        {editable && segments.length > 0 ? (
          <SegmentedControl label="View" segments={segments} value={shown} onValueChange={setMode} />
        ) : null}
      </ViewerBar>
      <SaveProblem file={file} />
      {kind === "html" && shown === "read" && allowScripts ? (
        <p className="shrink-0 border-b border-border bg-status-needs-you-tint px-3 py-1.5 text-small text-status-needs-you-text">
          Scripts in this page can run. They stay sandboxed: no network, no access to Matrix or your files.
        </p>
      ) : null}
      <DocumentBody
        entry={entry}
        kind={kind}
        mode={shown}
        text={file.text}
        allowScripts={allowScripts}
        onEdit={file.edit}
      />
      <DiscardDialog
        open={asking || requested}
        name={entry.name}
        saving={saving}
        onCancel={stopAsking}
        onDiscard={() => {
          setAsking(false);
          clearDraft(entry.path);
          onClose();
        }}
        onSave={() =>
          void file.save().then((done) => {
            if (!done) return stopAsking();
            setAsking(false);
            onClose();
          })
        }
      />
    </div>
  );
};
