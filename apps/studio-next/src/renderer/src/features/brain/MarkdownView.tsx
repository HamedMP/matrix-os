import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { Icon } from "@matrix-os/studio-ui";
import type { Block, Inline } from "./markdown";

/** Renders parsed note blocks as React text (A1 body: 14/22 text, 16 medium headings, round task checks). */
export function MarkdownView({ blocks, onWikilink, onToggleTask }: { blocks: readonly Block[]; onWikilink(target: string): void; onToggleTask?(line: number): void }) {
  return (
    <div className="flex flex-col gap-3">
      {blocks.map((block, index) => <BlockView key={index} block={block} onWikilink={onWikilink} onToggleTask={onToggleTask} />)}
    </div>
  );
}

function BlockView({ block, onWikilink, onToggleTask }: { block: Block; onWikilink(target: string): void; onToggleTask?(line: number): void }) {
  const inline = (inlines: Inline[]) => <Inlines inlines={inlines} onWikilink={onWikilink} />;
  switch (block.kind) {
    case "heading":
      return block.level === 1
        ? <h2 className="type-title mt-2 text-text-primary">{inline(block.inlines)}</h2>
        : <h3 className="mt-1 text-[15px] leading-6 font-semibold text-text-primary">{inline(block.inlines)}</h3>;
    case "task":
      return (
        <div className="flex items-start gap-2.5">
          <button
            type="button"
            role="checkbox"
            aria-checked={block.done}
            aria-label={block.done ? "Mark not done" : "Mark done"}
            disabled={!onToggleTask}
            onClick={() => onToggleTask?.(block.line)}
            className={`mt-[3px] flex size-4 shrink-0 items-center justify-center rounded-full border ${block.done ? "border-status-done bg-status-done text-brand-on-accent" : "border-border-strong bg-surface-base hover:border-text-muted"}`}
          >
            {block.done ? <Icon icon={Check} size={10} /> : null}
          </button>
          <span className="type-chat text-text-primary">{inline(block.inlines)}</span>
        </div>
      );
    case "bullet":
      return (
        <div className="flex items-start gap-2.5 pl-1">
          <span aria-hidden className="mt-[9px] size-1 shrink-0 rounded-full bg-text-muted" />
          <span className="type-chat text-text-primary">{inline(block.inlines)}</span>
        </div>
      );
    case "code":
      return <pre className="type-mono-13 overflow-x-auto rounded-md bg-surface-sunken p-3 text-text-primary">{block.text}</pre>;
    case "properties":
      return (
        <div className="type-mono-13 mt-1 flex flex-wrap gap-x-5 gap-y-1 self-start rounded-md bg-surface-sunken px-3 py-2.5">
          {block.pairs.map(([key, value]) => (
            <span key={key} className="flex gap-2.5"><span className="text-text-muted">{key}</span><span className="text-text-primary">{value}</span></span>
          ))}
        </div>
      );
    default:
      return <p className="type-chat text-text-primary">{inline(block.inlines)}</p>;
  }
}

function Inlines({ inlines, onWikilink }: { inlines: Inline[]; onWikilink(target: string): void }): ReactNode {
  return inlines.map((part, index) => {
    switch (part.kind) {
      case "bold": return <strong key={index} className="font-semibold">{part.text}</strong>;
      case "code": return <code key={index} className="type-mono rounded-[4px] bg-surface-sunken px-1">{part.text}</code>;
      case "wikilink":
        return <button key={index} type="button" onClick={() => onWikilink(part.target)} className="text-brand-accent hover:underline">{part.label}</button>;
      case "link":
        return <a key={index} href={part.href} target="_blank" rel="noreferrer noopener" className="text-brand-accent hover:underline">{part.label}</a>;
      default: return <span key={index}>{part.text}</span>;
    }
  });
}
