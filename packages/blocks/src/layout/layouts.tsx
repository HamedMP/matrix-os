/** Layout blocks: stack, grid, split and page. Tabs lives in tabs.tsx (it needs Radix). */
import { Children, type CSSProperties } from "react";
import { z } from "zod/v4";
import { defineBlock } from "../manifest.js";
import { gap } from "../styles.js";

const GapSchema = z.enum(["sm", "md", "lg"]).default("md");
const NARROW = 480;

export const layoutStack = defineBlock({
  manifest: {
    type: "layout.stack",
    version: 1,
    category: "layout",
    summary: "Places children one after another, in a column or a row.",
    props: z.object({ direction: z.enum(["column", "row"]).default("column"), gap: GapSchema, align: z.enum(["start", "center", "stretch"]).default("stretch") }),
    binds: {},
    events: {},
    children: { min: 0, max: 200 },
    size: { minSpan: 1, idealSpan: 12, minHeight: 1 },
    use: ["a simple vertical flow of blocks", "a row of two or three small blocks"],
    avoid: ["aligned columns of different widths: use layout.grid"],
    examples: [{ prompt: "Put today's tasks under the weather", node: { id: "n_today", type: "layout.stack", props: { gap: "md" }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "group", label: "Stack" },
  },
  Component: ({ props, width, children }) => {
    const row = props.direction === "row" && width >= NARROW;
    const style: CSSProperties = { display: "flex", flexDirection: row ? "row" : "column", gap: gap(props.gap), alignItems: props.align, minWidth: 0 };
    return <div role="group" style={style}>{children}</div>;
  },
});

export const layoutGrid = defineBlock({
  manifest: {
    type: "layout.grid",
    version: 1,
    category: "layout",
    summary: "A 12-column grid; each child sets its span. Collapses to one column at phone width.",
    props: z.object({ columns: z.int().min(1).max(12).default(12), gap: GapSchema }),
    binds: {},
    events: {},
    children: { min: 0, max: 200 },
    size: { minSpan: 1, idealSpan: 12, minHeight: 1 },
    use: ["a dashboard of cards of different widths", "a home view"],
    avoid: ["a single column of blocks: use layout.stack"],
    examples: [{ prompt: "Three cards in a row", node: { id: "n_cards", type: "layout.grid", props: { columns: 12, gap: "md" }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "group", label: "Grid" },
  },
  Component: ({ node, props, width, children }) => {
    const columns = width < NARROW ? 1 : props.columns;
    const childNodes = node.children ?? [];
    return (
      <div role="group" style={{ display: "grid", gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: gap(props.gap) }}>
        {Children.map(children, (child, index) => {
          const layout = childNodes[index]?.layout;
          const span = Math.min(layout?.span ?? columns, columns);
          return (
            <div style={{ gridColumn: `span ${span}`, gridRow: layout?.rowSpan ? `span ${layout.rowSpan}` : undefined, minWidth: 0 }}>
              {child}
            </div>
          );
        })}
      </div>
    );
  },
});

const RATIOS = { "1:1": "1fr 1fr", "1:2": "1fr 2fr", "2:1": "2fr 1fr" } as const;

export const layoutSplit = defineBlock({
  manifest: {
    type: "layout.split",
    version: 1,
    category: "layout",
    summary: "Two panes side by side, such as a list and its detail. Stacks at phone width.",
    props: z.object({ ratio: z.enum(["1:1", "1:2", "2:1"]).default("1:2"), gap: GapSchema }),
    binds: {},
    events: {},
    children: { min: 2, max: 2 },
    size: { minSpan: 6, idealSpan: 12, minHeight: 4 },
    use: ["a list beside the selected item", "an editor beside its preview"],
    avoid: ["more than two panes: use layout.grid"],
    examples: [{ prompt: "Chats on the left, the open chat on the right", node: { id: "n_chats", type: "layout.split", props: { ratio: "1:2" }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "group", label: "Split" },
  },
  Component: ({ props, width, children }) => (
    <div role="group" style={{ display: "grid", gridTemplateColumns: width < NARROW ? "minmax(0, 1fr)" : RATIOS[props.ratio], gap: gap(props.gap) }}>
      {children}
    </div>
  ),
});

const MAX_WIDTH = { md: 720, lg: 1120, full: undefined } as const;

export const layoutPage = defineBlock({
  manifest: {
    type: "layout.page",
    version: 1,
    category: "layout",
    summary: "A full page with an optional title and subtitle above its content.",
    props: z.object({
      title: z.string().max(60).optional(),
      subtitle: z.string().max(120).optional(),
      maxWidth: z.enum(["md", "lg", "full"]).default("lg"),
    }),
    binds: {},
    events: {},
    children: { min: 0, max: 200 },
    size: { minSpan: 12, idealSpan: 12, minHeight: 6 },
    use: ["the outer frame of an app view", "a settings page"],
    avoid: ["a card inside another view: use layout.stack"],
    examples: [{ prompt: "A Money page", node: { id: "n_page", type: "layout.page", props: { title: "Money" }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "region", label: "Page" },
  },
  Component: ({ props, children }) => (
    <section aria-label={props.title ?? "Page"} style={{ margin: "0 auto", width: "100%", maxWidth: MAX_WIDTH[props.maxWidth], display: "grid", gap: gap("lg") }}>
      {props.title || props.subtitle ? (
        <header style={{ display: "grid", gap: "calc(var(--space) * 0.5)" }}>
          {props.title ? <h1 style={{ margin: 0, fontSize: 28, fontWeight: 400, color: "var(--tx)" }}>{props.title}</h1> : null}
          {props.subtitle ? <p style={{ margin: 0, color: "var(--mu)", fontSize: 15 }}>{props.subtitle}</p> : null}
        </header>
      ) : null}
      {children}
    </section>
  ),
});
