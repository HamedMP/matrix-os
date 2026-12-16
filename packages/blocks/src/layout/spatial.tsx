/** layout.orbit, layout.rail and layout.stage. Each stacks into one column at phone width instead of squeezing. */
import type { CSSProperties, ReactNode } from "react";
import { layoutOrbitManifest, layoutRailManifest, layoutStageManifest, RAIL_WIDTHS, STAGE_WIDTHS } from "../manifests/layout.js";
import { defineBlock } from "../manifest.js";
import { gap } from "../styles.js";

const NARROW = 480;
const ORBIT_MAX = 760;

function round(value: number): number {
  return Math.round(value * 100) / 100 || 0;
}

interface Placed {
  key: string;
  child: ReactNode;
  ring: number;
  x: number;
  y: number;
}

/** Places orbiting children: `layout.ring` (outermost by default) and `layout.angle` in degrees, 0 at the right, clockwise. */
function place(children: ReactNode[], layouts: Array<{ id: string; ring?: number; angle?: number }>, rings: number): Placed[] {
  const automatic = layouts.filter((layout) => layout.angle === undefined).length;
  let next = 0;
  return children.map((child, index) => {
    const layout = layouts[index]!;
    const ring = Math.min(Math.max(layout.ring ?? rings, 1), rings);
    const angle = layout.angle ?? -90 + (360 * next++) / Math.max(automatic, 1);
    const radius = (ring / rings) * 50;
    const radians = (angle * Math.PI) / 180;
    return { key: layout.id, child, ring, x: round(radius * Math.cos(radians)), y: round(radius * Math.sin(radians)) };
  });
}

const centred: CSSProperties = { position: "absolute", transform: "translate(-50%, -50%)" };

export const layoutOrbit = defineBlock({
  manifest: layoutOrbitManifest,
  Component: ({ node, props, width, children = [] }) => {
    const nodes = node.children ?? [];
    const keyAt = (index: number) => nodes[index]?.id ?? `child-${index}`;
    if (width < NARROW) {
      return (
        <div role="group" aria-label={props.label} style={{ display: "flex", flexDirection: "column", gap: gap("md") }}>
          {children.map((child, index) => <div key={keyAt(index)} style={{ minWidth: 0 }}>{child}</div>)}
        </div>
      );
    }
    const [center, ...orbiting] = children;
    const layouts = orbiting.map((_, index) => ({ id: keyAt(index + 1), ring: nodes[index + 1]?.layout?.ring, angle: nodes[index + 1]?.layout?.angle }));
    return (
      <div role="group" aria-label={props.label} style={{ width: "100%", maxWidth: ORBIT_MAX, margin: "0 auto", padding: "calc(var(--space) * 8)", boxSizing: "border-box" }}>
        <div style={{ position: "relative", width: "100%", aspectRatio: "1 / 1" }}>
          {Array.from({ length: props.rings }, (_, index) => (
            <span key={index} aria-hidden style={{ ...centred, left: "50%", top: "50%", width: `${((index + 1) / props.rings) * 100}%`, aspectRatio: "1 / 1", borderRadius: "50%", border: "1px solid var(--ln)" }} />
          ))}
          {center !== undefined ? (
            <div data-orbit="center" style={{ ...centred, left: "50%", top: "50%", maxWidth: "40%" }}>{center}</div>
          ) : null}
          {place(orbiting, layouts, props.rings).map((item) => (
            <div key={item.key} data-orbit={`ring-${item.ring}`} style={{ ...centred, left: `${50 + item.x}%`, top: `${50 + item.y}%`, maxWidth: "36%" }}>
              {item.child}
            </div>
          ))}
        </div>
      </div>
    );
  },
});

export const layoutRail = defineBlock({
  manifest: layoutRailManifest,
  Component: ({ props, width, children = [] }) => {
    const narrow = width < NARROW;
    const railWidth = `${RAIL_WIDTHS[props.width]}px`;
    const columns = narrow ? "minmax(0, 1fr)" : props.side === "end" ? `minmax(0, 1fr) ${railWidth}` : `${railWidth} minmax(0, 1fr)`;
    const [rail, ...rest] = children;
    return (
      <div style={{ display: "grid", gridTemplateColumns: columns, gap: gap(props.gap), minWidth: 0 }}>
        <aside aria-label={props.label} style={{ minWidth: 0, order: !narrow && props.side === "end" ? 1 : 0 }}>{rail}</aside>
        <div style={{ display: "flex", flexDirection: "column", gap: gap(props.gap), minWidth: 0 }}>{rest}</div>
      </div>
    );
  },
});

export const layoutStage = defineBlock({
  manifest: layoutStageManifest,
  Component: ({ props, children = [] }) => (
    <section aria-label={props.label} style={{ display: "grid", placeItems: "center", minHeight: "100%", boxSizing: "border-box", padding: "calc(var(--space) * 3)", paddingBottom: "var(--composer-room, 96px)" }}>
      <div style={{ width: "100%", maxWidth: `${STAGE_WIDTHS[props.maxWidth]}px`, minWidth: 0 }}>{children[0]}</div>
    </section>
  ),
});
