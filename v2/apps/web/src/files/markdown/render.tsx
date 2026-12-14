import { cn } from "@mos/ui/lib/utils";
import { Square, SquareCheck } from "lucide-react";
import { useMemo, type ReactNode } from "react";

import type { Inline } from "./inline";
import { parseMarkdown, type Align, type Block } from "./parse";

const inlines = (nodes: readonly Inline[]): ReactNode => nodes.map(renderInline);

const renderInline = (node: Inline): ReactNode => {
  switch (node.type) {
    case "text":
      return node.text;
    case "code":
      return (
        <code key={node.id} className="rounded-sm bg-muted px-1 py-px font-mono text-mono">
          {node.text}
        </code>
      );
    case "strong":
      return (
        <strong key={node.id} className="font-semibold">
          {inlines(node.children)}
        </strong>
      );
    case "em":
      return <em key={node.id}>{inlines(node.children)}</em>;
    case "del":
      return (
        <del key={node.id} className="text-muted-foreground">
          {inlines(node.children)}
        </del>
      );
    case "link":
      return node.href === null ? (
        <span key={node.id} className="underline decoration-border underline-offset-2">
          {inlines(node.children)}
        </span>
      ) : (
        <a
          key={node.id}
          href={node.href}
          target="_blank"
          rel="noreferrer noopener"
          className="underline decoration-input underline-offset-2 hover:decoration-foreground"
        >
          {inlines(node.children)}
        </a>
      );
    case "image":
      return (
        <span key={node.id} className="text-muted-foreground">
          {node.alt ? `[${node.alt}]` : "[image]"}
        </span>
      );
    case "break":
      return <br key={node.id} />;
  }
};

const headingClass = ["text-title", "text-heading", "text-body font-semibold", "text-body font-semibold"];

const alignClass = (align: Align | undefined) =>
  align === "center" ? "text-center" : align === "right" ? "text-right" : "text-left";

const renderBlock = (block: Block): ReactNode => {
  switch (block.type) {
    case "heading": {
      const className = cn("mt-2 text-balance first:mt-0", headingClass[block.level - 1] ?? "font-medium");
      const children = inlines(block.children);
      if (block.level === 1)
        return (
          <h1 key={block.id} className={className}>
            {children}
          </h1>
        );
      if (block.level === 2)
        return (
          <h2 key={block.id} className={className}>
            {children}
          </h2>
        );
      if (block.level === 3)
        return (
          <h3 key={block.id} className={className}>
            {children}
          </h3>
        );
      return (
        <h4 key={block.id} className={className}>
          {children}
        </h4>
      );
    }
    case "paragraph":
      return <p key={block.id}>{inlines(block.children)}</p>;
    case "code":
      return (
        <pre key={block.id} className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-mono">
          <code>{block.text}</code>
        </pre>
      );
    case "quote":
      return (
        <blockquote key={block.id} className="flex flex-col gap-2 border-l-2 border-border pl-3 text-muted-foreground">
          {block.blocks.map(renderBlock)}
        </blockquote>
      );
    case "list": {
      const items = block.items.map((item) => (
        <li key={item.id} className={cn("pl-1", item.checked !== null && "-ml-5 list-none")}>
          <div className="flex gap-2">
            {item.checked === null ? null : item.checked ? (
              <SquareCheck aria-label="Done" className="mt-1 size-4 shrink-0 text-muted-foreground" />
            ) : (
              <Square aria-label="Not done" className="mt-1 size-4 shrink-0 text-muted-foreground" />
            )}
            <div className="flex min-w-0 flex-col gap-1">{item.blocks.map(renderBlock)}</div>
          </div>
        </li>
      ));
      return block.ordered ? (
        <ol key={block.id} start={block.start} className="flex list-decimal flex-col gap-1 pl-5">
          {items}
        </ol>
      ) : (
        <ul key={block.id} className="flex list-disc flex-col gap-1 pl-5">
          {items}
        </ul>
      );
    }
    case "rule":
      return <hr key={block.id} className="border-border" />;
    case "table":
      return (
        <div key={block.id} className="overflow-x-auto rounded-md border border-border">
          <table className="w-full border-collapse text-small">
            <thead>
              <tr className="border-b border-border">
                {block.head.map((cell, column) => (
                  <th key={cell.id} className={cn("px-2 py-1.5 font-medium", alignClass(block.align[column]))}>
                    {inlines(cell.children)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row) => (
                <tr key={row.id} className="border-b border-border last:border-b-0">
                  {row.cells.map((cell, column) => (
                    <td key={cell.id} className={cn("px-2 py-1.5 tabular-nums", alignClass(block.align[column]))}>
                      {inlines(cell.children)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
};

export const Markdown = ({ source, size = "page" }: { readonly source: string; readonly size?: "page" | "card" }) => {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col text-foreground wrap-anywhere",
        size === "page" ? "gap-3 text-chat" : "gap-1.5 text-small",
      )}
    >
      {blocks.map(renderBlock)}
    </div>
  );
};
