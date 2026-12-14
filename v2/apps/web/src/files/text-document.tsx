import { filesLimits, type FileEntry, type FileErrorCode, type FileVersion } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { useState, type KeyboardEvent } from "react";

import { HtmlPage } from "./html-page";
import { LoadingState } from "./loading";
import { Markdown } from "./markdown/render";
import { errorText, FileProblem } from "./problem";
import { useDelayed, useFileQuery, useFiles } from "./use-files";
import { ViewerBar } from "./viewer-bar";

type Kind = "markdown" | "html" | "text";
type Mode = "read" | "edit";

const modeLabels: Record<Kind, { read: string; edit: string }> = {
  markdown: { read: "Preview", edit: "Edit" },
  html: { read: "Page", edit: "Source" },
  text: { read: "Read", edit: "Edit" },
};

type Saved = { readonly text: string; readonly version: FileVersion };
type Status = { readonly state: "idle" | "saving" } | { readonly state: "error"; readonly code: FileErrorCode };

type TextDocumentProps = { readonly entry: FileEntry; readonly kind: Kind; readonly onClose: () => void };

export const TextDocument = ({ entry, kind, onClose }: TextDocumentProps) => {
  const files = useFiles();
  const doc = useFileQuery(`text:${entry.path}`, () => files.readText({ path: entry.path }));
  const slow = useDelayed(doc.result === undefined, 200);
  const editable = entry.size <= filesLimits.editableBytes;
  const [mode, setMode] = useState<Mode>(kind === "text" && editable ? "edit" : "read");
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [status, setStatus] = useState<Status>({ state: "idle" });
  const [allowScripts, setAllowScripts] = useState(false);

  if (doc.result === undefined) return slow ? <LoadingState /> : null;
  if (!doc.result.ok) {
    return (
      <>
        <ViewerBar entry={entry} onClose={onClose} />
        <FileProblem code={doc.result.error} subject="file" onRetry={doc.reload} />
      </>
    );
  }

  const base = saved ?? { text: doc.result.value.text, version: doc.result.value.version };
  const text = draft ?? base.text;
  const dirty = draft !== null && draft !== base.text;

  const save = async (expected: FileVersion) => {
    if (draft === null) return;
    setStatus({ state: "saving" });
    const result = await files.writeText({ path: entry.path, text: draft, expected });
    if (!result.ok) return setStatus({ state: "error", code: result.error });
    setSaved({ text: draft, version: result.value.version });
    setStatus({ state: "idle" });
  };

  const overwrite = async () => {
    const fresh = await files.readText({ path: entry.path });
    if (!fresh.ok) return setStatus({ state: "error", code: fresh.error });
    await save(fresh.value.version);
  };

  const reload = () => {
    setDraft(null);
    setSaved(null);
    setStatus({ state: "idle" });
    doc.reload();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (dirty && status.state !== "saving") void save(base.version);
    } else if (event.key === "Escape" && !dirty && !(event.target instanceof HTMLTextAreaElement)) {
      event.preventDefault();
      onClose();
    }
  };

  const labels = modeLabels[kind];
  const shown = mode === "edit" && editable ? "edit" : "read";

  return (
    <div tabIndex={-1} autoFocus className="flex min-h-0 flex-1 flex-col outline-none" onKeyDown={onKeyDown}>
      <ViewerBar entry={entry} onClose={onClose}>
        {kind === "html" && shown === "read" ? (
          <Button variant={allowScripts ? "secondary" : "ghost"} onClick={() => setAllowScripts(!allowScripts)}>
            {allowScripts ? "Turn scripts off" : "Allow scripts"}
          </Button>
        ) : null}
        {dirty || status.state === "saving" ? (
          <Button variant="primary" disabled={status.state === "saving"} onClick={() => void save(base.version)}>
            {status.state === "saving" ? "Saving…" : "Save ⌘S"}
          </Button>
        ) : null}
        {editable && kind !== "text" ? (
          <SegmentedControl
            label="View"
            segments={[
              { value: "read", label: labels.read },
              { value: "edit", label: labels.edit },
            ]}
            value={shown}
            onValueChange={setMode}
          />
        ) : null}
      </ViewerBar>
      {status.state === "error" ? (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-muted px-3 py-2 text-small"
        >
          <span className="min-w-0 flex-1">{errorText(status.code)}</span>
          {status.code === "conflict" ? (
            <>
              <Button onClick={reload}>Reload from disk</Button>
              <Button variant="ghost" onClick={() => void overwrite()}>
                Keep my version
              </Button>
            </>
          ) : (
            <Button onClick={() => void save(base.version)}>Try again</Button>
          )}
        </div>
      ) : null}
      {kind === "html" && shown === "read" && allowScripts ? (
        <p className="shrink-0 border-b border-border bg-status-needs-you-tint px-3 py-1.5 text-small text-status-needs-you-text">
          Scripts in this page can run. They stay sandboxed: no network, no access to Matrix or your files.
        </p>
      ) : null}
      {shown === "edit" ? (
        <textarea
          aria-label={`Edit ${entry.name}`}
          value={text}
          spellCheck={kind === "markdown"}
          wrap={kind === "markdown" ? "soft" : "off"}
          maxLength={filesLimits.textBytes}
          onChange={(event) => setDraft(event.target.value)}
          className="block min-h-0 w-full flex-1 resize-none bg-background px-4 py-3 font-mono text-mono text-foreground outline-none"
        />
      ) : kind === "markdown" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-6 py-5">
            <Markdown source={text.slice(0, filesLimits.editableBytes)} />
          </div>
        </div>
      ) : kind === "html" ? (
        <HtmlPage entry={entry} source={text} allowScripts={allowScripts} />
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto px-4 py-3 font-mono text-mono text-foreground">{text}</pre>
      )}
    </div>
  );
};
