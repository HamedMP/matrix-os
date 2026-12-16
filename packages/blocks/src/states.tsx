/**
 * The one wrapper every block renders through. It draws loading, empty, error
 * and too-small states, so a view never has to describe them (spec 2797 →
 * Component registry → Rules every block follows).
 */
import type { ReactNode } from "react";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { minimumWidth, type BlockDefinition } from "./manifest.js";
import { quiet, surface } from "./styles.js";

export type BlockStatus = "loading" | "ready" | "empty" | "error";
type DrawnState = BlockStatus | "too-small";

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

/** Empty when at least one bound prop has arrived and every arrived bound prop is empty. */
function defaultIsEmpty(binds: readonly string[], data: Record<string, unknown>): boolean {
  const present = binds.filter((key) => Object.hasOwn(data, key));
  return present.length > 0 && present.every((key) => isEmptyValue(data[key]));
}

function Frame({ state, children, label }: { state: DrawnState; children: ReactNode; label: string }) {
  return (
    <div
      data-block-state={state}
      role={state === "error" ? "alert" : "status"}
      aria-busy={state === "loading" ? true : undefined}
      aria-label={label}
      style={{ ...surface, minHeight: 88, display: "grid", placeItems: "center", textAlign: "center" }}
    >
      {children}
    </div>
  );
}

function Shimmer() {
  return (
    <div aria-hidden style={{ display: "grid", gap: "var(--space)", width: "100%" }}>
      {[72, 100, 56].map((percent) => (
        <span key={percent} style={{ display: "block", height: 10, width: `${percent}%`, borderRadius: "var(--r1)", background: "var(--s3)" }} />
      ))}
    </div>
  );
}

export interface BlockViewProps {
  definition: BlockDefinition<any>;
  node: ViewNode;
  data: Record<string, unknown>;
  status: BlockStatus;
  width: number;
  onEvent: (event: string, payload: unknown) => void;
  children?: ReactNode[];
}

export function BlockView({ definition, node, data, status, width, onEvent, children }: BlockViewProps) {
  const { manifest, Component } = definition;
  const binds = Object.keys(manifest.binds);
  const label = node.props && typeof node.props.label === "string" ? node.props.label : manifest.a11y.label;
  const parsed = manifest.props.safeParse(node.props ?? {});

  if (!parsed.success || status === "error") {
    return (
      <Frame state="error" label={label}>
        <p style={quiet}>This could not load.</p>
      </Frame>
    );
  }
  if (binds.length > 0 && width < minimumWidth(manifest)) {
    return (
      <Frame state="too-small" label={label}>
        <p style={quiet}>Too small to show</p>
      </Frame>
    );
  }
  if (status === "loading") {
    return (
      <Frame state="loading" label={label}>
        <Shimmer />
      </Frame>
    );
  }
  const empty = status === "empty" || (binds.length > 0 && (manifest.isEmpty ? manifest.isEmpty(data) : defaultIsEmpty(binds, data)));
  if (empty) {
    return (
      <Frame state="empty" label={label}>
        <p style={quiet}>{manifest.empty}</p>
      </Frame>
    );
  }
  return (
    <div data-block-state="ready" data-block-type={manifest.type} style={{ minWidth: 0 }}>
      <Component node={node} props={parsed.data} data={data} width={width} emit={onEvent}>
        {children}
      </Component>
    </div>
  );
}
