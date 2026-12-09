import type { ReactNode } from "react";
import { cx } from "../lib/cx";

/** A gallery board, styled like the Figma "Board / …" frames: title, the Figma note, then the live component. */
export function Board({ title, node, note, children, className, surface = "base" }: {
  title: string;
  /** Figma node id of the component set, for side-by-side checks. */
  node: string;
  note: string;
  children: ReactNode;
  className?: string;
  /** Some boards sit on the chrome surface in Figma (rows, sidebars). */
  surface?: "base" | "chrome";
}) {
  return (
    <section
      aria-label={title}
      data-figma={node}
      className={cx("flex flex-col gap-3 rounded-[16px] border border-border-default p-6", surface === "chrome" ? "bg-surface-chrome" : "bg-surface-base", className)}
    >
      <header className="flex flex-col gap-3">
        <h2 className="type-heading m-0 flex items-baseline gap-2 text-text-primary">
          {title}
          <span className="type-caption font-mono text-text-faint">{node}</span>
        </h2>
        <p className="type-small m-0 text-text-muted">{note}</p>
      </header>
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("flex flex-wrap items-center gap-3", className)}>{children}</div>;
}
