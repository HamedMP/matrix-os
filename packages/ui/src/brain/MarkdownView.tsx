import { useMemo, type ReactNode } from "react";
import { parseBlocks, type Block, type InlineLine, type InlineNode } from "./markdown-blocks.js";

/** Whether a wiki-link target names a note: resolved, missing, or not known yet (shown as a link). */
export type WikiLinkStatus = "resolved" | "unresolved" | "unknown";

export interface MarkdownViewProps {
  content: string;
  /** Flips the task checkbox on that 0-based source line (through the editor's draft). */
  onToggleTask(line: number): void;
  /** Opens a [[wiki link]] target by name. */
  onOpenLink(target: string): void;
  linkStatus?(target: string): WikiLinkStatus;
  /** A click on empty space (not on text or a control) enters editing. */
  onEdit(): void;
}

function Inline({ nodes, onOpenLink, linkStatus }: { nodes: readonly InlineNode[]; onOpenLink(target: string): void; linkStatus?(target: string): WikiLinkStatus }): ReactNode {
  return nodes.map((node) => {
    const index = node.at;
    switch (node.t) {
      case "text": return <span key={index}>{node.text}</span>;
      case "code": return <code key={index} className="mxb-md__code">{node.text}</code>;
      case "bold": return <strong key={index}><Inline nodes={node.children} onOpenLink={onOpenLink} linkStatus={linkStatus} /></strong>;
      case "italic": return <em key={index}><Inline nodes={node.children} onOpenLink={onOpenLink} linkStatus={linkStatus} /></em>;
      case "tag": return <span key={index} className="mxb-md__tag">#{node.tag}</span>;
      case "link":
        return (
          <a key={index} className="mxb-md__link" href={node.href} target="_blank" rel="noopener noreferrer">
            <Inline nodes={node.children} onOpenLink={onOpenLink} linkStatus={linkStatus} />
          </a>
        );
      case "wiki": {
        const missing = linkStatus?.(node.target) === "unresolved";
        return (
          <button key={index} type="button" className={`mxb-md__wiki${missing ? " mxb-md__wiki--missing" : ""}`}
            title={missing ? "No note yet" : node.target} onClick={() => onOpenLink(node.target)}>
            {node.label}
          </button>
        );
      }
    }
  });
}

function Lines({ lines, onOpenLink, linkStatus }: { lines: readonly InlineLine[]; onOpenLink(target: string): void; linkStatus?(target: string): WikiLinkStatus }) {
  return lines.map((line, index) => (
    <span key={line.line}>
      {index > 0 && <br />}
      <Inline nodes={line.inline} onOpenLink={onOpenLink} linkStatus={linkStatus} />
    </span>
  ));
}

function BlockView({ block, props }: { block: Block; props: MarkdownViewProps }) {
  const { onOpenLink, linkStatus } = props;
  switch (block.kind) {
    case "properties":
      return (
        <dl className="mxb-md__props" aria-label="Properties">
          {block.entries.map(([key, value]) => (
            <div key={key} className="mxb-md__prop"><dt>{key}</dt><dd>{value || "—"}</dd></div>
          ))}
        </dl>
      );
    case "heading": {
      const Tag = (`h${block.level}`) as "h1" | "h2" | "h3";
      return <Tag className={`mxb-md__h mxb-md__h${block.level}`}><Inline nodes={block.inline} onOpenLink={onOpenLink} linkStatus={linkStatus} /></Tag>;
    }
    case "paragraph": return <p className="mxb-md__p"><Lines lines={block.lines} onOpenLink={onOpenLink} linkStatus={linkStatus} /></p>;
    case "quote": return <blockquote className="mxb-md__quote"><Lines lines={block.lines} onOpenLink={onOpenLink} linkStatus={linkStatus} /></blockquote>;
    case "code": return <pre className="mxb-md__pre"><code>{block.text}</code></pre>;
    case "rule": return <hr className="mxb-md__rule" />;
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      const tasks = block.items.some((item) => item.task);
      return (
        <List className={`mxb-md__list${tasks ? " mxb-md__list--tasks" : ""}`}>
          {block.items.map((item) => (
            <li key={item.line} className={item.task ? `mxb-md__task${item.task.checked ? " mxb-md__task--done" : ""}` : undefined}>
              {item.task ? (
                <label className="mxb-md__task-label">
                  <input type="checkbox" className="mxb-md__check" checked={item.task.checked} onChange={() => props.onToggleTask(item.line)} />
                  <span><Inline nodes={item.inline} onOpenLink={onOpenLink} linkStatus={linkStatus} /></span>
                </label>
              ) : <Inline nodes={item.inline} onOpenLink={onOpenLink} linkStatus={linkStatus} />}
            </li>
          ))}
        </List>
      );
    }
  }
}

/**
 * The rendered note (Figma A1 3158:149730). React elements only: no HTML from the note is ever
 * interpreted, links are http(s) only, and Brain's comment markers never show.
 */
export function MarkdownView(props: MarkdownViewProps) {
  const blocks = useMemo(() => parseBlocks(props.content), [props.content]);
  return (
    <div className="mxb-md" data-testid="markdown-view">
      {/* Empty space around the text is this button: a click there starts editing. Keyboard: Edit / ⌘⇧E. */}
      <div className="mxb-md__inner">
        <button type="button" className="mxb-md__backdrop" tabIndex={-1} aria-label="Edit note" onClick={props.onEdit} />
        <div className="mxb-md__body">
          {blocks.length === 0
            ? <button type="button" className="mxb-md__empty" onClick={props.onEdit}>Empty note. Start writing</button>
            : blocks.map((block) => <BlockView key={block.line} block={block} props={props} />)}
        </div>
      </div>
    </div>
  );
}
