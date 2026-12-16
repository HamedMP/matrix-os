/** files.tree, worktree.list and preview. */
import { useState, type CSSProperties, type ReactNode } from "react";
import { filesTreeManifest, previewManifest, worktreeListManifest } from "../manifests/code.js";
import { defineBlock } from "../manifest.js";
import { rowKey, rowsOf } from "../format.js";
import { label, rowButton, surface } from "../styles.js";
import { num, record, text } from "../values.js";

const MAX_NODES = 1000;
const MAX_DEPTH = 12;
const MAX_COLLAPSED = 500;

interface FileNode {
  path: string;
  name: string;
  status: string;
  children: FileNode[] | null;
}

/** Bound trees are untrusted: names are capped, depth and node count are bounded. */
function readTree(value: unknown): FileNode[] {
  let budget = MAX_NODES;
  const walk = (input: unknown, parent: string, depth: number): FileNode[] => {
    const items = Array.isArray(input) ? input : [input];
    const nodes: FileNode[] = [];
    for (const item of items) {
      const entry = record(item);
      const name = text(entry.name, 120);
      if (!name || budget <= 0) continue;
      budget -= 1;
      const path = parent ? `${parent}/${name}` : name;
      const children = Array.isArray(entry.children) ? (depth < MAX_DEPTH ? walk(entry.children, path, depth + 1) : []) : null;
      nodes.push({ path, name, status: text(entry.status, 12), children });
    }
    return nodes;
  };
  return walk(value, "", 0);
}

const itemButton: CSSProperties = { ...rowButton, minHeight: 36, fontSize: 14 };

export const filesTree = defineBlock({
  manifest: filesTreeManifest,
  Component: ({ node, props, data, emit }) => {
    const [collapsed, setCollapsed] = useState<string[]>([]);
    const closed = new Set(collapsed);
    const selectable = Boolean(node.actions?.open);
    const toggle = (path: string) => setCollapsed(closed.has(path) ? collapsed.filter((entry) => entry !== path) : [...collapsed, path].slice(-MAX_COLLAPSED));
    const draw = (nodes: FileNode[], depth: number): ReactNode =>
      nodes.map((file) => {
        const indent = { paddingInlineStart: `calc(var(--space) * ${1 + depth * 2})` };
        if (file.children) {
          const open = !closed.has(file.path);
          return (
            <li key={file.path} role="treeitem" aria-label={file.name} aria-expanded={open} aria-selected={false}>
              <button type="button" aria-label={file.name} onClick={() => toggle(file.path)} style={{ ...itemButton, ...indent }}>
                <span aria-hidden style={{ color: "var(--mu)", width: 12 }}>{open ? "▾" : "▸"}</span>
                {file.name}
              </button>
              {open && file.children.length > 0 ? <ul role="group" style={{ listStyle: "none", margin: 0, padding: 0 }}>{draw(file.children, depth + 1)}</ul> : null}
            </li>
          );
        }
        const content = (
          <>
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.name}</span>
            {file.status === "new" ? <span style={{ ...label, fontSize: 11, color: "var(--ok)" }}>new</span> : null}
            {file.status === "changed" ? <span aria-label="changed" style={{ width: 6, height: 6, borderRadius: 3, background: "var(--ac)" }} /> : null}
          </>
        );
        return (
          <li key={file.path} role="treeitem" aria-label={file.name} aria-selected={false}>
            {selectable ? (
              <button type="button" aria-label={file.name} onClick={() => emit("open", { path: file.path.slice(0, 1024) })} style={{ ...itemButton, ...indent, paddingInlineStart: `calc(var(--space) * ${2.5 + depth * 2})` }}>{content}</button>
            ) : (
              <div style={{ ...itemButton, ...indent, paddingInlineStart: `calc(var(--space) * ${2.5 + depth * 2})`, cursor: "default" }}>{content}</div>
            )}
          </li>
        );
      });
    return (
      <ul role="tree" aria-label={props.label} style={{ ...surface, listStyle: "none", margin: 0, padding: "var(--space)", display: "grid" }}>
        {draw(readTree(data.tree), 0)}
      </ul>
    );
  },
});

export const worktreeList = defineBlock({
  manifest: worktreeListManifest,
  Component: ({ node, props, data, emit }) => {
    const canReview = Boolean(node.actions?.review);
    return (
      <ul aria-label={props.label || "Worktrees"} style={{ ...surface, listStyle: "none", margin: 0, display: "grid", gap: 2 }}>
        {rowsOf(data.rows, props.max).map((row, index) => {
          const name = text(row.name, 80);
          const added = num(row.added) ?? 0;
          const removed = num(row.removed) ?? 0;
          const changed = added > 0 || removed > 0;
          return (
            <li key={rowKey(row, index)} style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)", minHeight: 56, padding: "var(--space) calc(var(--space) * 0.5)", borderBottom: "1px solid var(--ln)" }}>
              <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
                <span style={{ fontFamily: "ui-monospace, monospace", fontSize: 14 }}>{name}</span>
                <span style={{ ...label, fontSize: 12 }}>{text(row.summary, 80)}</span>
              </span>
              {changed ? (
                <span style={{ ...label, fontSize: 12, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{`+${added} −${removed}`}</span>
              ) : null}
              {canReview && changed ? (
                <button type="button" aria-label={`Review ${name}`} onClick={() => emit("review", { row })} style={{ minHeight: 44, padding: "0 calc(var(--space) * 1.75)", borderRadius: "var(--r2)", border: "1px solid var(--ln2)", background: "transparent", color: "var(--tx)", font: "inherit", fontSize: 13, cursor: "pointer" }}>
                  Review
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  },
});

/** Only web addresses become links; anything else is shown as text. */
function webAddress(value: string): { href: string; shown: string } | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return { href: url.href.replace(/\/$/, ""), shown: `${url.host}${url.pathname === "/" ? "" : url.pathname}` };
}

export const preview = defineBlock({
  manifest: previewManifest,
  Component: ({ props, data, children }) => {
    const page = record(data.page);
    const url = text(page.url, 500);
    const address = webAddress(url);
    const status = text(page.status, 24);
    return (
      <section aria-label={props.label} style={{ ...surface, padding: 0, overflow: "hidden", display: "grid" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space)", padding: "var(--space)", borderBottom: "1px solid var(--ln)" }}>
          <span style={{ flex: 1, minWidth: 0, minHeight: 32, display: "flex", alignItems: "center", padding: "0 calc(var(--space) * 1.5)", borderRadius: 16, background: "var(--s2)", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {address ? (
              <a href={address.href} target="_blank" rel="noopener noreferrer" style={{ color: "var(--mu)" }}>{address.shown}</a>
            ) : (
              <span style={{ color: "var(--mu)" }}>{url}</span>
            )}
          </span>
          {status ? <span style={{ ...label, fontSize: 12, padding: "2px 10px", borderRadius: 12, background: "var(--s3)" }}>{status}</span> : null}
        </div>
        <div style={{ padding: "calc(var(--space) * 2)", minHeight: 120, background: "var(--bg)" }}>{children}</div>
      </section>
    );
  },
});
