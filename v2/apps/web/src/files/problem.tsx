import { filesLimits, type FileErrorCode } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { StateMessage, type StateTone } from "@mos/ui/components/state-message";
import { FileQuestion, FileWarning, FolderSearch, HardDrive, Lock, RotateCw, TriangleAlert } from "lucide-react";
import { use, type ReactNode } from "react";

import { FilesScope } from "./computer";

type Copy = { readonly icon: ReactNode; readonly tone: StateTone; readonly title: string; readonly body: string };

const copy = (code: FileErrorCode, subject: "folder" | "file", remote: boolean): Copy => {
  switch (code) {
    case "unavailable":
      return {
        icon: <HardDrive />,
        tone: "neutral",
        title: window.matrixDesktop ? "This computer is unavailable" : "Files need the desktop app",
        body: "Open Matrix on this computer, or connect it to matrix-core, to browse its files.",
      };
    case "not-found":
      return {
        icon: <FolderSearch />,
        tone: "neutral",
        title: `This ${subject} doesn't exist`,
        body: "It may have been moved, renamed or deleted.",
      };
    case "not-allowed":
      return {
        icon: <Lock />,
        tone: "failed",
        title: "You don't have access",
        body: "Matrix opens files inside your home folder that your account can read.",
      };
    case "too-large":
      return {
        icon: <FileWarning />,
        tone: "warning",
        title: "This file is too large to open here",
        body: remote
          ? `Matrix can open remote files up to ${filesLimits.remoteBytes / 1024} KiB.`
          : "Open it in its default app instead.",
      };
    case "not-text":
      return {
        icon: <FileQuestion />,
        tone: "neutral",
        title: "This file isn't text",
        body: remote ? "Save a copy to open it on this computer." : "Open it in its default app to see what’s inside.",
      };
    case "not-a-folder":
    case "not-a-file":
    case "conflict":
    case "exists":
    case "invalid":
    case "failed":
      return {
        icon: <TriangleAlert />,
        tone: "failed",
        title: `Couldn't open this ${subject}`,
        body: "Something went wrong reading it. Try again in a moment.",
      };
  }
};

type FileProblemProps = {
  readonly code: FileErrorCode;
  readonly subject: "folder" | "file";
  readonly onRetry?: () => void;
  readonly action?: ReactNode;
};

export const FileProblem = ({ code, subject, onRetry, action }: FileProblemProps) => {
  const { icon, tone, title, body } = copy(code, subject, use(FilesScope) !== undefined);
  const retry =
    onRetry !== undefined && (code === "failed" || code === "not-found" || code === "unavailable") ? (
      <Button onClick={onRetry}>
        <RotateCw />
        Try again
      </Button>
    ) : undefined;
  return (
    <div className="grid h-full place-items-center">
      <StateMessage
        icon={icon}
        tone={tone}
        title={title}
        body={body}
        {...(retry || action
          ? {
              action: (
                <>
                  {retry}
                  {action}
                </>
              ),
            }
          : {})}
      />
    </div>
  );
};

export const errorText = (code: FileErrorCode) => {
  if (code === "conflict") return "This file changed on disk since you opened it.";
  if (code === "too-large") return "This file is too large to save here.";
  if (code === "not-allowed") return "You don't have permission to change this file.";
  if (code === "unavailable") return "Check the connection to this computer and try again.";
  return "Couldn't save this file. Try again.";
};
