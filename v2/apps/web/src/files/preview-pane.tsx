import { filesLimits, viewerFor, type FileEntry, type ListFilesResult } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { SquareArrowOutUpRight } from "lucide-react";

import { EntryIcon, formatSize, kindLabel } from "./format";
import { Markdown } from "./markdown/render";
import { homePath } from "./paths";
import { useFileQuery, useFiles } from "./use-files";
import { OpenInDefaultApp } from "./viewer-bar";

const PreviewBody = ({ entry }: { readonly entry: FileEntry }) => {
  const files = useFiles();
  const viewer = viewerFor(entry.mime);
  const textual = (viewer === "markdown" || viewer === "text") && entry.size <= filesLimits.editableBytes;
  const streamed = viewer === "image" || viewer === "audio" || viewer === "video";
  const text = useFileQuery(textual ? `preview-text:${entry.path}:${entry.modifiedAt}` : null, () =>
    files.readText({ path: entry.path }),
  );
  const media = useFileQuery(streamed ? `preview-media:${entry.path}:${entry.modifiedAt}` : null, () =>
    files.mediaUrl({ path: entry.path }),
  );

  if (textual && text.result?.ok) {
    return (
      <div className="max-h-80 w-full overflow-hidden rounded-md bg-muted p-3">
        {viewer === "markdown" ? (
          <Markdown source={text.result.value.text.slice(0, 4000)} size="card" />
        ) : (
          <pre className="font-mono text-mono text-muted-foreground">
            {text.result.value.text.split("\n").slice(0, 24).join("\n")}
          </pre>
        )}
      </div>
    );
  }
  if (streamed && media.result?.ok) {
    const src = media.result.value.url;
    if (viewer === "image") {
      return (
        <img
          src={src}
          alt={entry.name}
          className="max-h-60 w-full rounded-md bg-muted object-contain"
          draggable={false}
        />
      );
    }
    if (viewer === "video")
      return <video src={src} controls preload="metadata" className="w-full rounded-md bg-muted" />;
    return <audio src={src} controls preload="metadata" className="w-full" />;
  }
  return (
    <div className="grid h-28 w-full place-items-center rounded-md bg-muted text-muted-foreground [&_svg]:size-8 [&_svg]:stroke-1">
      <EntryIcon entry={entry} />
    </div>
  );
};

type PreviewPaneProps = {
  readonly folder: FileEntry;
  readonly entries: ListFilesResult;
  readonly selected: FileEntry | undefined;
  readonly onOpen: (entry: FileEntry) => void;
};

export const PreviewPane = ({ folder, entries, selected, onOpen }: PreviewPaneProps) => {
  const subject = selected ?? folder;
  const meta = selected
    ? [kindLabel(selected), ...(selected.kind === "file" ? [formatSize(selected)] : []), "This computer"]
    : [`${entries.total} ${entries.total === 1 ? "item" : "items"}`, "This computer"];

  return (
    <aside
      aria-label="Preview"
      className="hidden w-80 shrink-0 flex-col items-start gap-2 overflow-y-auto border-l border-border p-4 @3xl/folder:flex"
    >
      <h2 className="w-full truncate text-heading">{subject.path === homePath ? "Home" : subject.name}</h2>
      <p className="text-small text-muted-foreground">{meta.join(" · ")}</p>
      {selected?.kind === "file" ? <PreviewBody key={selected.path} entry={selected} /> : null}
      {selected && selected.kind !== "symlink" ? (
        <div className="flex flex-wrap gap-1">
          <Button onClick={() => onOpen(selected)}>
            <SquareArrowOutUpRight />
            Open
          </Button>
          <OpenInDefaultApp entry={selected} variant="ghost" />
        </div>
      ) : null}
      {selected?.kind === "symlink" ? (
        <p className="text-small text-muted-foreground">This link points outside your home folder.</p>
      ) : null}
    </aside>
  );
};
