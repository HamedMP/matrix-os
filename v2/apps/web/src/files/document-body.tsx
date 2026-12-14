import { filesLimits, type FileEntry } from "@mos/contracts";

import { delimiterFor, parseDelimited } from "./csv";
import { CsvTable } from "./csv-table";
import { HtmlPage } from "./html-page";
import { Markdown } from "./markdown/render";

export type DocumentKind = "markdown" | "html" | "text" | "table";
export type DocumentMode = "edit" | "split" | "read";

type EditorProps = {
  readonly entry: FileEntry;
  readonly kind: DocumentKind;
  readonly text: string;
  readonly onEdit: (text: string) => void;
};

const Editor = ({ entry, kind, text, onEdit }: EditorProps) => (
  <textarea
    aria-label={`Edit ${entry.name}`}
    value={text}
    autoFocus
    spellCheck={kind === "markdown"}
    wrap={kind === "markdown" ? "soft" : "off"}
    maxLength={filesLimits.textBytes}
    onChange={(event) => onEdit(event.target.value)}
    className="block min-h-0 w-full min-w-0 flex-1 resize-none bg-background px-5 py-4 font-mono text-mono text-foreground outline-none"
  />
);

type ReaderProps = {
  readonly entry: FileEntry;
  readonly kind: DocumentKind;
  readonly text: string;
  readonly allowScripts: boolean;
};

const Reader = ({ entry, kind, text, allowScripts }: ReaderProps) => {
  if (kind === "markdown") {
    return (
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-6 py-5">
          <Markdown source={text.slice(0, filesLimits.editableBytes)} />
        </div>
      </div>
    );
  }
  if (kind === "html") return <HtmlPage entry={entry} source={text} allowScripts={allowScripts} />;
  if (kind === "table") {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <CsvTable table={parseDelimited(text, delimiterFor(entry.mime) ?? ",")} fill />
      </div>
    );
  }
  return <pre className="min-h-0 flex-1 overflow-auto px-5 py-4 font-mono text-mono text-foreground">{text}</pre>;
};

type DocumentBodyProps = EditorProps & { readonly mode: DocumentMode; readonly allowScripts: boolean };

export const DocumentBody = ({ mode, allowScripts, ...props }: DocumentBodyProps) => {
  if (mode === "edit") return <Editor {...props} />;
  if (mode === "read") return <Reader {...props} allowScripts={allowScripts} />;
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col border-r border-border">
        <Editor {...props} />
      </div>
      <Reader {...props} allowScripts={allowScripts} />
    </div>
  );
};
