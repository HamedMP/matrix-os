import { FileText, Folder, Sparkles, SquareArrowOutUpRight, SquareTerminal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button, EmptyState, Spinner } from "@matrix-os/studio-ui";
import { filesApi } from "./api";
import { parseMarkdown } from "./markdown";
import { formatSize, kindOf, officeAppFor, previewKindOf } from "./model";
import type { FileRowData } from "./use-rows";

type Content =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "text"; text: string; truncated: boolean }
  | { status: "image"; url: string }
  | { status: "error" };

function usePreviewContent(row: FileRowData | null): Content {
  const [content, setContent] = useState<Content>({ status: "idle" });
  const path = row?.trash ? null : row?.type === "file" ? row.path : null;
  const kind = path ? previewKindOf(path) : "none";
  useEffect(() => {
    if (!path || kind === "none" || kind === "pdf") { setContent({ status: "idle" }); return; }
    const controller = new AbortController();
    let url: string | null = null;
    setContent({ status: "loading" });
    const work = kind === "image"
      ? filesApi.imageUrl(path, controller.signal).then((objectUrl) => { url = objectUrl; return { status: "image", url: objectUrl } as const; })
      : filesApi.readText(path, controller.signal).then((result) => ({ status: "text", ...result }) as const);
    work.then(
      (next) => { if (!controller.signal.aborted) setContent(next); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[files] preview unavailable", error instanceof Error ? error.name : "UnknownError");
        setContent({ status: "error" });
      },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, kind]);
  return content;
}

/**
 * Preview pane (36.1 `Preview · README.md`, 320px): name, kind · size · computer, the rendered
 * content on the sunken card, then Ask agent and Open terminal here.
 */
export function PreviewPane({ row, computerLabel, onAsk, onTerminal, onOpen, folderCount }: {
  row: FileRowData | null;
  computerLabel: string;
  onAsk(row: FileRowData): void;
  onTerminal(row: FileRowData): void;
  onOpen(row: FileRowData): void;
  folderCount?: number;
}) {
  const content = usePreviewContent(row);
  const blocks = useMemo(() => (content.status === "text" && row && previewKindOf(row.name) === "markdown" ? parseMarkdown(content.text) : null), [content, row]);
  if (!row) {
    return (
      <aside aria-label="Preview" className="flex w-[320px] shrink-0 flex-col border-l border-border-default">
        <EmptyState icon={FileText} title="Nothing selected" description="Pick a file to preview it." className="m-auto" />
      </aside>
    );
  }
  const meta = [kindOf(row), row.type === "file" ? formatSize(row.size) : folderCount !== undefined ? `${folderCount} items` : null, computerLabel].filter(Boolean).join(" · ");
  const preview = previewKindOf(row.name);
  return (
    <aside aria-label={`Preview · ${row.name}`} className="flex w-[320px] shrink-0 flex-col items-start gap-2 overflow-y-auto border-l border-border-default p-4">
      <h2 className="type-heading m-0 max-w-full truncate text-text-primary">{row.name}</h2>
      <p className="type-small m-0 text-text-muted">{meta}</p>
      {row.type === "directory" ? null : (
        <div className="flex max-h-[420px] w-full flex-col items-start gap-1.5 overflow-hidden rounded-md bg-surface-sunken p-3">
          {content.status === "loading" ? <Spinner size={14} /> : null}
          {content.status === "error" ? <span className="type-small text-text-muted">Can’t preview this file.</span> : null}
          {content.status === "image" ? <img src={content.url} alt={row.name} className="max-h-[300px] w-full rounded-sm object-contain" /> : null}
          {blocks ? blocks.map((block, index) => <MarkdownLine key={index} block={block} />) : null}
          {content.status === "text" && !blocks ? <pre className="type-mono m-0 w-full overflow-hidden whitespace-pre-wrap break-words text-text-muted">{content.text.slice(0, 4000)}</pre> : null}
          {content.status === "idle" ? (
            <span className="type-small text-text-muted">{preview === "pdf" ? "PDF preview opens in the viewer." : "No preview for this kind."}</span>
          ) : null}
        </div>
      )}
      {row.trash ? null : (
        <>
          <Button size="sm" variant="outline" icon={Sparkles} onClick={() => onAsk(row)}>Ask agent about this file</Button>
          <Button size="sm" variant="ghost" icon={SquareTerminal} onClick={() => onTerminal(row)}>Open terminal here</Button>
          {row.type === "file" && (officeAppFor(row.name) || preview === "pdf") ? (
            <Button size="sm" variant="ghost" icon={SquareArrowOutUpRight} onClick={() => onOpen(row)}>Open</Button>
          ) : null}
          {row.type === "directory" ? <Button size="sm" variant="ghost" icon={Folder} onClick={() => onOpen(row)}>Open folder</Button> : null}
        </>
      )}
    </aside>
  );
}

function MarkdownLine({ block }: { block: ReturnType<typeof parseMarkdown>[number] }) {
  switch (block.kind) {
    case "h1": return <p className="type-title m-0 text-text-primary">{block.text}</p>;
    case "h2":
    case "h3": return <p className="type-body-strong m-0 text-text-primary">{block.text}</p>;
    case "li": return <p className="type-small m-0 text-text-primary">• {block.text}</p>;
    case "code": return <p className="type-mono m-0 w-full truncate whitespace-pre text-text-muted">{block.text.split("\n").join(" · ")}</p>;
    default: return <p className="type-small m-0 text-text-primary">{block.text}</p>;
  }
}
