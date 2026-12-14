import type { FileEntry, FileErrorCode } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { Kbd } from "@mos/ui/components/kbd";
import { ExternalLink, FolderOpen, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { EntryIcon, formatSize, kindLabel } from "./format";
import { computerOf } from "./paths";
import { useFiles } from "./use-files";

export const defaultAppShortcut = "⇧⌘O";

export const isDefaultAppKey = (event: { readonly key: string; readonly shiftKey: boolean } & Modifiers) =>
  (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "o";

type Modifiers = { readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean };

const openProblem = (code: FileErrorCode) =>
  code === "not-allowed" ? "Matrix doesn't open programs or scripts." : "Couldn't open it in another app.";

export const OpenInDefaultApp = ({
  entry,
  variant = "secondary",
  compact = false,
}: {
  readonly entry: FileEntry;
  readonly variant?: "secondary" | "ghost";
  readonly compact?: boolean;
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
  if (computerOf(entry.path)) return null;
  if (compact) {
    return (
      <IconButton
        size="sm"
        label={problem ?? `Open in default app ${defaultAppShortcut}`}
        icon={<ExternalLink />}
        onClick={() => {
          if (!busy) void open();
        }}
      />
    );
  }
  return (
    <span className="flex items-center gap-2">
      {problem === null ? null : <span className="text-small text-muted-foreground">{problem}</span>}
      <Button variant={variant} disabled={busy} onClick={() => void open()}>
        <ExternalLink />
        Open in default app
        <Kbd>{defaultAppShortcut}</Kbd>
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

export const ViewerBar = ({ entry, layout = "inline", dirty = false, onClose, onReveal, children }: ViewerBarProps) => {
  return (
    <div className="@container/bar flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1.5">
      <span className="flex min-w-0 flex-1 basis-36 items-center gap-2 [&>svg]:size-4 [&>svg]:shrink-0">
        <EntryIcon entry={entry} />
        <span className="min-w-0 truncate font-medium">{entry.name}</span>
        {dirty ? <span className="shrink-0 text-small text-muted-foreground">Edited</span> : null}
        <span className="hidden shrink-0 text-small text-muted-foreground @2xl/bar:inline">
          {`${kindLabel(entry)} · ${formatSize(entry)}`}
        </span>
      </span>
      <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
        {children}
        <OpenInDefaultApp entry={entry} compact={layout === "inline"} />
        {onReveal ? <IconButton size="sm" label="Show in folder ⌥⌘R" icon={<FolderOpen />} onClick={onReveal} /> : null}
        {layout === "inline" ? <IconButton size="sm" label="Close ⎋" icon={<X />} onClick={onClose} /> : null}
      </span>
    </div>
  );
};
