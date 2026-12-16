/**
 * layout.free, layout.dock, layout.window and layout.sheet: the Desktop and
 * Canvas layouts. Transient panels overlay and never push content (UX guide);
 * each stacks into one column at phone width instead of squeezing.
 */
import { useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { FREE_DEFAULT, layoutDockManifest, layoutFreeManifest, layoutSheetManifest, layoutWindowManifest, SHEET_WIDTHS } from "../manifests/frames.js";
import { defineBlock } from "../manifest.js";
import { gap, surface } from "../styles.js";
import { useStartingAt } from "../hooks.js";

const NARROW = 480;

interface Box {
  key: string;
  child: ReactNode;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Stored geometry first; children without it go in a row below everything placed, so none hides another. */
function placeFree(children: ReactNode[], nodes: ViewNode[]): Box[] {
  const placed = nodes.map((node) => node?.layout).filter((layout) => layout?.x !== undefined && layout?.y !== undefined);
  const below = placed.reduce((bottom, layout) => Math.max(bottom, layout!.y! + (layout!.h ?? FREE_DEFAULT.h)), 0);
  let next = 0;
  return children.map((child, index) => {
    const layout = nodes[index]?.layout ?? {};
    const w = layout.w ?? FREE_DEFAULT.w;
    const h = layout.h ?? FREE_DEFAULT.h;
    const key = nodes[index]?.id ?? `child-${index}`;
    if (layout.x !== undefined && layout.y !== undefined) return { key, child, x: layout.x, y: layout.y, w, h };
    const x = FREE_DEFAULT.gap + next++ * (FREE_DEFAULT.w + FREE_DEFAULT.gap);
    return { key, child, x, y: below + FREE_DEFAULT.gap, w, h };
  });
}

export const layoutFree = defineBlock({
  manifest: layoutFreeManifest,
  Component: ({ node, props, width, children = [] }) => {
    const boxes = placeFree(children, node.children ?? []);
    if (width < NARROW) {
      const ordered = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);
      return (
        <div role="group" aria-label={props.label} style={{ display: "flex", flexDirection: "column", gap: gap("md") }}>
          {ordered.map((box) => <div key={box.key} style={{ minWidth: 0 }}>{box.child}</div>)}
        </div>
      );
    }
    const right = boxes.reduce((edge, box) => Math.max(edge, box.x + box.w), 0);
    const bottom = boxes.reduce((edge, box) => Math.max(edge, box.y + box.h), 0);
    const dots: CSSProperties = props.dots ? { backgroundImage: "radial-gradient(var(--ln2) 1px, transparent 1px)", backgroundSize: `${16 * props.zoom}px ${16 * props.zoom}px` } : {};
    return (
      <div role="group" aria-label={props.label} style={{ position: "relative", width: "100%", height: `${Math.max(bottom, 1) * props.zoom}px`, minHeight: 240, overflow: "auto", ...dots }}>
        <div style={{ position: "absolute", left: 0, top: 0, width: `${right}px`, height: `${bottom}px`, transform: `scale(${props.zoom})`, transformOrigin: "0 0" }}>
          {boxes.map((box) => (
            <div key={box.key} data-free-slot style={{ position: "absolute", left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px`, minWidth: 0 }}>
              {box.child}
            </div>
          ))}
        </div>
      </div>
    );
  },
});

export const layoutDock = defineBlock({
  manifest: layoutDockManifest,
  Component: ({ props, width, children = [] }) => {
    const [reached, setReached] = useState(false);
    const narrow = width < NARROW;
    const edge = narrow ? "bottom" : props.edge;
    const shown = narrow || !props.autohide || reached;
    const [dock, ...rest] = children;
    const across = edge === "bottom";
    const layout: CSSProperties = across
      ? { display: "grid", gridTemplateRows: "minmax(0, 1fr) auto", gap: gap(props.gap), minHeight: "100%" }
      : { display: "grid", gridTemplateColumns: edge === "start" ? "auto minmax(0, 1fr)" : "minmax(0, 1fr) auto", gap: gap(props.gap), minHeight: "100%" };
    const hidden: CSSProperties = shown ? {} : { opacity: 0, transform: across ? "translateY(60%)" : `translateX(${edge === "start" ? "-60%" : "60%"})` };
    return (
      <div style={layout}>
        <nav
          aria-label={props.label}
          data-dock={shown ? "shown" : "hidden"}
          onMouseEnter={() => setReached(true)}
          onMouseLeave={() => setReached(false)}
          onFocus={() => setReached(true)}
          onBlur={() => setReached(false)}
          style={{ order: across || edge === "end" ? 1 : 0, justifySelf: across ? "center" : undefined, alignSelf: across ? undefined : "center", minWidth: 0, maxWidth: "100%", padding: 6, borderRadius: "var(--r3)", background: "var(--s1)", border: "1px solid var(--ln)", transition: "opacity 160ms, transform 160ms", ...hidden }}
        >
          {dock}
        </nav>
        <div style={{ display: "flex", flexDirection: "column", gap: gap(props.gap), minWidth: 0, minHeight: 0 }}>{rest}</div>
      </div>
    );
  },
});

export const layoutWindow = defineBlock({
  manifest: layoutWindowManifest,
  Component: ({ node, props, emit, children = [] }) => (
    <section aria-label={props.title} style={{ ...surface, padding: 0, display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <header style={{ display: "flex", alignItems: "center", gap: "var(--space)", minHeight: 44, padding: "0 4px 0 calc(var(--space) * 1.5)", borderBottom: "1px solid var(--ln)" }}>
        <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: "var(--ac)", flex: "none" }} />
        <h2 style={{ margin: 0, flex: 1, minWidth: 0, fontSize: 14, fontWeight: 400 }}>{props.title}</h2>
        {node.actions?.close ? (
          <button type="button" aria-label={`Close ${props.title}`} onClick={() => emit("close", {})} style={{ minWidth: 44, minHeight: 44, padding: 0, border: 0, background: "transparent", color: "var(--mu)", font: "inherit", fontSize: 16, cursor: "pointer" }}>×</button>
        ) : null}
      </header>
      <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "calc(var(--space) * 1.5)" }}>{children[0]}</div>
    </section>
  ),
});

export const layoutSheet = defineBlock({
  manifest: layoutSheetManifest,
  Component: ({ node, props, width, emit, children = [] }) => {
    const [open, setOpen] = useStartingAt(node.id, true);
    const behind = children.length > 1 ? children[0] : null;
    const sheet = children.length > 1 ? children[children.length - 1] : children[0];
    const close = () => {
      setOpen(false);
      if (node.actions?.close) emit("close", {});
    };
    const keys = (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      close();
    };
    const modal = props.modal && open;
    const panel: CSSProperties = {
      ...surface,
      position: "absolute",
      top: 0,
      bottom: 0,
      left: props.side === "end" ? "auto" : 0,
      right: props.side === "end" ? 0 : "auto",
      height: "auto",
      maxHeight: "100%",
      margin: 0,
      width: width < NARROW ? "100%" : `${SHEET_WIDTHS[props.width]}px`,
      maxWidth: "100%",
      overflow: "auto",
      zIndex: 1,
    };
    return (
      <div style={{ position: "relative", minHeight: "100%", height: "100%" }}>
        <div inert={modal || undefined} style={{ height: "100%", minWidth: 0 }}>{behind}</div>
        {modal ? <div data-sheet-scrim aria-hidden onClick={close} style={{ position: "absolute", inset: 0, background: "var(--bg)", opacity: 0.6 }} /> : null}
        {open ? (
          props.modal ? (
            <dialog open aria-modal="true" aria-label={props.label} onKeyDown={keys} style={panel}>{sheet}</dialog>
          ) : (
            <aside aria-label={props.label} onKeyDown={keys} style={panel}>{sheet}</aside>
          )
        ) : null}
      </div>
    );
  },
});
