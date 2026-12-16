/**
 * Block manifests (spec 2797 → Component registry → Contract). The kernel plans
 * with manifests only, never with component code; the shell renders the same
 * components, so what the kernel plans is what the owner sees.
 */
import type { ComponentType, ReactNode } from "react";
import type { z } from "zod/v4";
import type { DataShape, ViewNode } from "@matrix-os/contracts/blackboard";

export type BlockCategory = "layout" | "data" | "chart" | "chat" | "agent" | "app" | "nav" | "input" | "code" | "system";

export interface BlockManifest<P> {
  type: string;
  /** Bump on any breaking prop change; old specs migrate. */
  version: number;
  category: BlockCategory;
  /** One line, written for the kernel. */
  summary: string;
  /** Static props; every field optional with a default. */
  props: z.ZodType<P>;
  /** Bindable props and the shape each accepts. */
  binds: Record<string, DataShape>;
  /** Events the block emits and their payloads. */
  events: Record<string, z.ZodType>;
  children?: { min: number; max: number; types?: string[] };
  /** Grid units at 12 columns. */
  size: { minSpan: number; idealSpan: number; minHeight: number };
  use: string[];
  avoid: string[];
  /** One to three, used as few-shot examples. */
  examples: Array<{ prompt: string; node: ViewNode }>;
  /** What the block says with no data. */
  empty: string;
  a11y: { role: string; label: string };
  /** Props holding short owner-facing copy; the validator's copy rules read only these. */
  copy?: readonly string[];
  /** Overrides the default "every bound value is empty" check. */
  isEmpty?: (data: Record<string, unknown>) => boolean;
}

export interface BlockRenderProps<P> {
  node: ViewNode;
  props: P;
  /** Resolved values for the node's bindings, keyed by prop name. */
  data: Record<string, unknown>;
  /** Width available to the block, in CSS pixels. */
  width: number;
  emit: (event: string, payload: unknown) => void;
  /** Rendered children, in the order of `node.children`. */
  children?: ReactNode[];
}

export interface BlockDefinition<P = unknown> {
  manifest: BlockManifest<P>;
  Component: ComponentType<BlockRenderProps<P>>;
}

/** Infers the props type of a manifest from its schema. */
export function blockManifest<P>(manifest: BlockManifest<P>): BlockManifest<P> {
  return manifest;
}

export function defineBlock<P>(definition: BlockDefinition<P>): BlockDefinition<P> {
  return definition;
}

/** Below this width a data block draws its too-small state instead of squeezing. */
export function minimumWidth(manifest: BlockManifest<unknown>): number {
  return manifest.size.minSpan * 40;
}
