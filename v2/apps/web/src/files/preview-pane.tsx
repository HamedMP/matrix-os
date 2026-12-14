import type { FileEntry } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Kbd } from "@mos/ui/components/kbd";
import { cn } from "@mos/ui/lib/utils";
import { FolderOpen, PanelRightOpen } from "lucide-react";
import { useState } from "react";

import { useFileComputer } from "./computer";
import { FilePreview, type Dimensions } from "./content";
import { detailedKind, formatFullDate, formatSize, kindLabel } from "./format";
import { computerOf, plainPath, crumbsFor, homePath, parentOf } from "./paths";
import { OpenInDefaultApp } from "./viewer-bar";

type PreviewPaneProps = {
  readonly subject: FileEntry;
  readonly summary?: string;
  readonly onOpen?: (entry: FileEntry) => void;
  readonly fill?: boolean;
};

const whereOf = (path: string, computer: string) => {
  const parent = parentOf(path);
  if (parent === null) return computer;
  return crumbsFor(parent)
    .map((crumb) => (plainPath(crumb.path) === homePath ? computer : crumb.label))
    .join(" › ");
};

const InfoRow = ({ label, value }: { readonly label: string; readonly value: string }) => (
  <div className="flex w-full items-start gap-2 text-small">
    <dt className="w-17.5 shrink-0 text-muted-foreground">{label}</dt>
    <dd className="min-w-0 flex-1 break-words">{value}</dd>
  </div>
);

export const PreviewPane = ({ subject, summary, onOpen, fill = false }: PreviewPaneProps) => {
  const computer = useFileComputer(subject.path)?.name ?? "Unavailable computer";
  const [dimensions, setDimensions] = useState<Dimensions | null>(null);
  const file = subject.kind === "file";
  const name = plainPath(subject.path) === homePath ? computer : subject.name;
  const meta = summary ?? [kindLabel(subject), ...(file ? [formatSize(subject)] : []), computer].join(" · ");

  return (
    <aside
      aria-label="Preview"
      className={cn(
        "flex min-h-0 flex-col items-start gap-2 overflow-y-auto p-4",
        fill ? "flex-1" : "w-full border-l border-border",
      )}
    >
      <h2 className="w-full truncate text-heading">{name}</h2>
      <p className="text-small text-muted-foreground">{meta}</p>
      {file ? <FilePreview key={subject.path} entry={subject} variant="pane" onDimensions={setDimensions} /> : null}
      {summary === undefined ? (
        <dl className="flex w-full flex-col gap-2 py-1">
          <InfoRow label="Kind" value={detailedKind(subject)} />
          {file ? (
            <InfoRow label="Size" value={`${formatSize(subject)} (${subject.size.toLocaleString()} bytes)`} />
          ) : null}
          {dimensions ? <InfoRow label="Dimensions" value={`${dimensions.width} × ${dimensions.height}`} /> : null}
          <InfoRow label="Where" value={whereOf(subject.path, computer)} />
          <InfoRow label="Modified" value={formatFullDate(subject.modifiedAt)} />
        </dl>
      ) : null}
      {onOpen && subject.kind !== "symlink" && summary === undefined ? (
        <div className="flex flex-wrap items-center gap-1">
          <Button onClick={() => onOpen(subject)}>
            {file ? <PanelRightOpen /> : <FolderOpen />}
            Open
            <Kbd>⌘↓</Kbd>
          </Button>
          {file ? <OpenInDefaultApp entry={subject} variant="ghost" /> : null}
        </div>
      ) : null}
      {subject.kind === "symlink" ? (
        <p className="text-small text-muted-foreground">
          {computerOf(subject.path)
            ? "Matrix doesn’t follow remote symbolic links."
            : "This link points outside your home folder."}
        </p>
      ) : null}
    </aside>
  );
};
