import type { FileEntry, FileErrorCode } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { ExternalLink, FolderOpen, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { EntryIcon, formatSize, kindLabel } from "./format";
import { useFiles } from "./use-files";

const openProblem = (code: FileErrorCode) =>
  code === "not-allowed" ? "Matrix doesn't open programs or scripts." : "Couldn't open it in another app.";

export const OpenInDefaultApp = ({
  entry,
  variant = "secondary",
}: {
  readonly entry: FileEntry;
  readonly variant?: "secondary" | "ghost";
}) => {
  const files = useFiles();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    setProblem(null);
    const result = await files.openWithSystem({ path: entry.path });
    setBusy(false);
    if (!result.ok) setProblem(openProblem(result.error));
  };
  return (
    <span className="flex items-center gap-2">
      {problem === null ? null : <span className="text-small text-muted-foreground">{problem}</span>}
      <Button variant={variant} disabled={busy} onClick={() => void open()}>
        <ExternalLink />
        Open in default app
      </Button>
    </span>
  );
};

export type ViewerLayout = "tab" | "inline";

type ViewerBarProps = {
  readonly entry: FileEntry;
  readonly layout?: ViewerLayout;
  readonly dirty?: boolean;
  readonly onClose: () => void;
  readonly onReveal?: () => void;
  readonly children?: ReactNode;
};

export const ViewerBar = ({ entry, layout = "inline", dirty = false, onClose, onReveal, children }: ViewerBarProps) => (
  <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
    <EntryIcon entry={entry} />
    <span className="min-w-0 truncate font-medium">{entry.name}</span>
    {dirty ? <span className="shrink-0 text-small text-muted-foreground">Edited</span> : null}
    <span className="shrink-0 text-small text-muted-foreground">{`${kindLabel(entry)} · ${formatSize(entry)}`}</span>
    <span className="flex-1" />
    {children}
    <OpenInDefaultApp entry={entry} />
    {onReveal ? <IconButton size="sm" label="Show in folder" icon={<FolderOpen />} onClick={onReveal} /> : null}
    {layout === "inline" ? <IconButton size="sm" label="Close ⎋" icon={<X />} onClick={onClose} /> : null}
  </div>
);
