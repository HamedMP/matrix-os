import { StudioSourceControlGatewayError } from "@matrix-os/client";
import { GitBranch } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../Button.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SourceControlView } from "./SourceControlView.js";
import type { SourceControlPort } from "./source-control-port.js";

export type OpenFolderSourceControl = (computerId: string, path: string, signal: AbortSignal) => Promise<SourceControlPort>;

type OpenResult = { port: SourceControlPort } | { atProjectLimit: boolean };

/** Hold the resolved port on the folder page so returning from Files or Work doesn't repeat registration. */
export function useFolderSourceControl(open: OpenFolderSourceControl | undefined, computerId: string, path: string) {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ attempt: number; result: OpenResult } | null>(null);
  useEffect(() => {
    if (!open || attempt === 0) return;
    const controller = new AbortController();
    open(computerId, path, controller.signal).then(
      (port) => {
        if (!controller.signal.aborted) setSettled({ attempt, result: { port } });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const atProjectLimit = error instanceof StudioSourceControlGatewayError && error.status === 409 && error.code === "folder_project_limit";
        if (!atProjectLimit) console.warn("[source-control] folder open failed", error instanceof Error ? error.name : typeof error);
        setSettled({ attempt, result: { atProjectLimit } });
      },
    );
    return () => controller.abort();
  }, [open, attempt, computerId, path]);

  const result = settled?.attempt === attempt ? settled.result : null;
  return {
    select: () => setAttempt((previous) => previous || 1),
    content: <FolderSourceControl result={result} onRetry={() => setAttempt((previous) => previous + 1)} />,
  };
}

function FolderSourceControl({ result, onRetry }: { result: OpenResult | null; onRetry(): void }) {
  if (!result) return <p role="status" className="st-sc-notice">Opening Source control…</p>;
  if ("port" in result) return <SourceControlView port={result.port} />;
  return (
    <EmptyState
      icon={GitBranch}
      title="Couldn't open Source control for this folder"
      description={result.atProjectLimit ? "This computer has reached the folder project limit. Remove a folder project and retry." : undefined}
      actions={<Button tone="studio" variant="outline" size="sm" onClick={onRetry}>Try again</Button>}
    />
  );
}
