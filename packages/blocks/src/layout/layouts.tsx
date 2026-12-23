/** Layout blocks: stack, grid, split and page. Tabs lives in tabs.tsx (it needs Radix). */
import { Children, type CSSProperties } from "react";
import { layoutStackManifest, layoutGridManifest, layoutSplitManifest, layoutPageManifest } from "../manifests/layout.js";
import { defineBlock } from "../manifest.js";
import { gap } from "../styles.js";

const NARROW = 480;

export const layoutStack = defineBlock({
  manifest: layoutStackManifest,
  Component: ({ props, width, children }) => {
    const row = props.direction === "row" && width >= NARROW;
    const style: CSSProperties = { display: "flex", flexDirection: row ? "row" : "column", gap: gap(props.gap), alignItems: props.align, minWidth: 0 };
    return <div role="group" style={style}>{children}</div>;
  },
});

export const layoutGrid = defineBlock({
  manifest: layoutGridManifest,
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
  manifest: layoutSplitManifest,
  Component: ({ props, width, children }) => (
    <div role="group" style={{ display: "grid", gridTemplateColumns: width < NARROW ? "minmax(0, 1fr)" : RATIOS[props.ratio], gap: gap(props.gap) }}>
      {children}
    </div>
  ),
});

const MAX_WIDTH = { md: 720, lg: 1120, full: undefined } as const;

export const layoutPage = defineBlock({
  manifest: layoutPageManifest,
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
