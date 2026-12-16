/**
 * Server-side static render of a view spec (spec 2797 → Quality loop;
 * Sharing and publishing). One HTML document, no script, every value escaped:
 * the critic scores it and matrix.page serves it.
 *
 * The gateway has no headless browser and no JSX build, so this draws the
 * spec itself rather than the React blocks: layout nodes become CSS grid and
 * flex boxes with the view's spans, other blocks become labelled sections
 * holding their bound values (tables, lists or figures) or their empty state.
 * Owner-made blocks run only in the sandboxed frame, so they render as a
 * labelled placeholder of their manifest's height. Theme tokens become CSS
 * variables, exactly as the host resolves them.
 *
 * Without `data` every binding renders as a neutral placeholder: the critic
 * judges layout and hierarchy, and owner data never reaches its model.
 */
import { resolveBlackboardTheme } from "@matrix-os/blocks/theme-check";
import { evaluateExpression, OWNER_BLOCK_TYPE, type BlackboardView, type Theme, type ViewNode } from "@matrix-os/contracts/blackboard";
import type { BlockCatalog } from "./validate.js";

export const RENDER_LIMITS = Object.freeze({ rows: 20, columns: 6, text: 200, bytes: 512 * 1024 });

export interface RenderInput {
  view: BlackboardView;
  theme: Theme;
  catalog: BlockCatalog;
  /** Source results by name; only these are drawn. Left out for the critic. */
  data?: Record<string, unknown>;
  /** Owner-made block heights by type. */
  ownerHeights?: ReadonlyMap<string, number>;
}

export class RenderTooLargeError extends Error {
  constructor() {
    super("render_too_large");
    this.name = "RenderTooLargeError";
  }
}

export interface RenderedView {
  html: string;
  nodes: number;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]!);
}

function text(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value) ?? "";
  return escapeHtml(raw.length > RENDER_LIMITS.text ? `${raw.slice(0, RENDER_LIMITS.text - 1)}…` : raw);
}

/** CSS custom property values from the resolver; anything that could leave the declaration is dropped. */
function cssVars(theme: Theme): string {
  const { vars } = resolveBlackboardTheme(theme);
  return Object.entries(vars)
    .filter(([name, value]) => /^--[a-z0-9-]{1,40}$/.test(name) && /^[^;{}<>\\]{1,200}$/.test(value))
    .map(([name, value]) => `${name}:${value}`)
    .join(";");
}

const BASE_CSS = [
  "*{box-sizing:border-box}",
  "body{margin:0;background:var(--bg);color:var(--tx);font-family:var(--font);line-height:1.4}",
  "main{max-width:1200px;margin:0 auto;padding:calc(var(--space) * 2)}",
  "h1{font-size:20px;margin:0 0 var(--space)}",
  ".s{display:flex;flex-direction:column;gap:var(--space)}",
  ".x{display:flex;gap:var(--space)}.x>*{flex:1}",
  ".g{display:grid;gap:var(--space)}",
  ".b{background:var(--s1);border-radius:var(--r2);padding:var(--space);min-width:0}",
  ".b[data-hero]{background:var(--s3)}",
  ".b h2{font-size:13px;color:var(--mu);margin:0 0 6px;font-weight:500}",
  ".v{font-size:22px;margin:0}.b[data-hero] .v{font-size:34px}",
  ".ph{display:block;height:14px;border-radius:var(--r1);background:var(--s3);margin:4px 0}",
  ".e{color:var(--mu);margin:0}",
  "table{width:100%;border-collapse:collapse;font-size:13px}td,th{text-align:left;padding:4px 6px;border-top:1px solid var(--s3)}",
  "ul{margin:0;padding-left:18px}",
].join("");

/** Cell text of one row value. */
function cell(value: unknown): string {
  return text(value && typeof value === "object" ? JSON.stringify(value) : value);
}

function drawValue(value: unknown, empty: string): string {
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) return `<p class="e">${text(empty)}</p>`;
  if (Array.isArray(value)) {
    const rows = value.slice(0, RENDER_LIMITS.rows);
    if (rows.every((row) => row && typeof row === "object" && !Array.isArray(row))) {
      const columns = [...new Set(rows.flatMap((row) => Object.keys(row as object)))].slice(0, RENDER_LIMITS.columns);
      const head = columns.map((column) => `<th>${text(column)}</th>`).join("");
      const body = rows.map((row) => `<tr>${columns.map((column) => `<td>${cell((row as Record<string, unknown>)[column])}</td>`).join("")}</tr>`).join("");
      return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    }
    return `<ul>${rows.map((item) => `<li>${cell(item)}</li>`).join("")}</ul>`;
  }
  return `<p class="v">${cell(value)}</p>`;
}

function label(node: ViewNode): string | null {
  for (const key of ["label", "title", "heading", "name"]) {
    const value = node.props?.[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

interface Drawing {
  input: RenderInput;
  scope: { data: Record<string, unknown> } | null;
  nodes: number;
}

function drawBlock(node: ViewNode, drawing: Drawing): string {
  const { input } = drawing;
  const hero = node.emphasis === "hero" ? " data-hero" : "";
  const title = label(node);
  const heading = title ? `<h2>${text(title)}</h2>` : "";
  if (OWNER_BLOCK_TYPE.test(node.type)) {
    const height = Math.min(input.ownerHeights?.get(node.type) ?? 120, 1200);
    return `<section class="b" data-type="${text(node.type)}"${hero} style="min-height:${height}px">${heading}<span class="ph"></span></section>`;
  }
  const manifest = input.catalog.manifest(node.type);
  const empty = manifest?.empty ?? "Nothing here yet";
  const binds = Object.entries(node.bind ?? {});
  const body = binds.length === 0
    ? ["text", "body", "content", "value"].map((key) => node.props?.[key]).filter((value) => typeof value === "string").map((value) => `<p>${text(value)}</p>`).join("")
    : binds.map(([prop, expression]) => drawing.scope
      ? drawValue(evaluateExpression(expression, drawing.scope), empty)
      : `<span class="ph" aria-label="${text(prop)}"></span>`).join("");
  return `<section class="b" data-type="${text(node.type)}"${hero}>${heading}${body}</section>`;
}

function drawNode(node: ViewNode, drawing: Drawing, depth: number): string {
  drawing.nodes += 1;
  // The view schema caps depth at 12; this guards a spec that skipped it.
  if (depth > 16) return "";
  const children = (node.children ?? []).map((child) => drawNode(child, drawing, depth + 1));
  switch (node.type) {
    case "layout.grid": {
      const columns = typeof node.props?.columns === "number" ? Math.min(Math.max(Math.trunc(node.props.columns), 1), 12) : 12;
      const cells = (node.children ?? []).map((child, index) => {
        const span = Math.min(Math.max(child.layout?.span ?? columns, 1), columns);
        return `<div style="grid-column:span ${span}">${children[index]}</div>`;
      });
      return `<div class="g" style="grid-template-columns:repeat(${columns},minmax(0,1fr))">${cells.join("")}</div>`;
    }
    case "layout.split":
      return `<div class="x">${children.join("")}</div>`;
    case "layout.stack":
    case "layout.tabs":
    case "layout.page": {
      const title = node.type === "layout.page" ? label(node) : null;
      return `<div class="s">${title ? `<h2>${text(title)}</h2>` : ""}${children.join("")}</div>`;
    }
    default:
      return drawBlock(node, drawing) + children.join("");
  }
}

/** The view as one static HTML document. */
export function renderViewHtml(input: RenderInput): RenderedView {
  const scope = input.data ? { data: { state: input.view.state ?? {}, ...input.data } } : null;
  const drawing: Drawing = { input, scope, nodes: 0 };
  const body = drawNode(input.view.root, drawing, 0);
  const html = [
    "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">",
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">",
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">",
    `<title>${text(input.view.name)}</title>`,
    `<style>:root{${cssVars(input.theme)}}${BASE_CSS}</style></head>`,
    `<body><main><h1>${text(input.view.name)}</h1>${body}</main></body></html>`,
  ].join("");
  if (Buffer.byteLength(html) > RENDER_LIMITS.bytes) throw new RenderTooLargeError();
  return { html, nodes: drawing.nodes };
}
