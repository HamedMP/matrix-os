import { ChevronRight } from "lucide-react";

import { cn } from "../lib/utils";

type DiffViewFile = {
  readonly path: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly lines: readonly string[];
};

const lineClass = (line: string) => {
  if (line.startsWith("@@")) return "bg-muted text-muted-foreground";
  if (line.startsWith("+")) return "bg-diff-add-bg text-diff-add-fg";
  if (line.startsWith("-")) return "bg-diff-del-bg text-diff-del-fg";
  return "text-foreground";
};

const rowsOf = (lines: readonly string[]) => {
  let row = 0;
  return lines.map((text) => ({ key: `row-${row++}`, text }));
};

const DiffView = ({ files, truncated }: { readonly files: readonly DiffViewFile[]; readonly truncated: boolean }) => (
  <div className="flex flex-col">
    {files.map((file) => (
      <details key={file.path} open className="group/file border-b border-border">
        <summary className="sticky top-0 z-10 flex h-row cursor-default list-none items-center gap-1.5 bg-background px-2 text-small select-none hover:bg-accent [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-(--duration-press) group-open/file:rotate-90" />
          <span className="min-w-0 flex-1 truncate font-mono text-mono" title={file.path}>
            {file.path}
          </span>
          <span className="shrink-0 text-caption text-muted-foreground">{file.status}</span>
          <span className="shrink-0 text-caption text-diff-add-fg tabular-nums">+{file.additions}</span>
          <span className="shrink-0 text-caption text-diff-del-fg tabular-nums">−{file.deletions}</span>
        </summary>
        {file.lines.length > 0 ? (
          <pre className="overflow-x-auto pb-1 font-mono text-mono">
            {rowsOf(file.lines).map((row) => (
              <div key={row.key} className={cn("min-w-full px-3 whitespace-pre", lineClass(row.text))}>
                {row.text || " "}
              </div>
            ))}
          </pre>
        ) : (
          <p className="px-3 pb-2 text-small text-muted-foreground">No text changes to show.</p>
        )}
      </details>
    ))}
    {truncated ? (
      <p className="px-3 py-2 text-small text-muted-foreground">The diff is too large to show in full.</p>
    ) : null}
  </div>
);

export { DiffView, type DiffViewFile };
