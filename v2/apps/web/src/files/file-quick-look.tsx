import type { FileEntry } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { QuickLook } from "@mos/ui/components/quick-look";
import type { KeyboardEvent } from "react";

import { FilePreview } from "./content";

type FileQuickLookProps = {
  readonly entry: FileEntry | null;
  readonly open: boolean;
  readonly opensInTab: boolean;
  readonly onClose: () => void;
  readonly onOpen: (entry: FileEntry) => void;
  readonly onMove?: (key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight") => void;
};

const interactive = (target: EventTarget) =>
  target instanceof HTMLElement && target.closest("button, video, audio, iframe, a, [role=button]") !== null;

export const FileQuickLook = ({ entry, open, opensInTab, onClose, onOpen, onMove }: FileQuickLookProps) => {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === " " && !interactive(event.target)) {
      event.preventDefault();
      onClose();
    } else if (
      onMove &&
      (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      event.preventDefault();
      onMove(event.key);
    }
  };
  return (
    <QuickLook
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={entry?.name ?? ""}
      hint="Space to close"
      onKeyDown={onKeyDown}
      actions={
        entry && entry.kind === "file" ? (
          <Button onClick={() => onOpen(entry)}>{opensInTab ? "Open in new tab" : "Open"}</Button>
        ) : null
      }
    >
      {entry ? <FilePreview key={entry.path} entry={entry} variant="look" /> : null}
    </QuickLook>
  );
};
