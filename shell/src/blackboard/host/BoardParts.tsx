"use client";

/**
 * Parts of the blackboard surface (spec 2797 → Host-drawn surfaces): the open
 * view drawn with the built-in blocks and the host's app frames, and the
 * Versions panel of the open view.
 */
import type { ComponentProps, ReactNode } from "react";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { useSelection } from "../select/store";
import { Versions } from "../select/Versions";
import { HostAppFrames } from "./AppFrames";
import { Renderer, type RendererProps, type SourceResults } from "./Renderer";

export interface BoardViewsProps {
  view: BlackboardView | null;
  results: SourceResults | null;
  width: number;
  drafted: boolean;
  selectedId: string | null;
  wrap(views: ReactNode): ReactNode;
  onAction?: RendererProps["onAction"];
  owner?: RendererProps["owner"];
}

export function BoardViews({ view, results, width, drafted, selectedId, wrap, onAction, owner }: BoardViewsProps) {
  if (!view) return null;
  return wrap(
    <HostAppFrames>
      <Renderer
        view={view}
        results={results}
        width={width}
        drafted={drafted}
        selectedId={selectedId}
        onNodeMenu={(nodeId, x, y) => useSelection.getState().openMenu({ viewId: view.id, nodeId, x, y })}
        onAction={onAction}
        owner={owner}
      />
    </HostAppFrames>,
  );
}

type VersionsProps = ComponentProps<typeof Versions>;

export function VersionsPanel({ viewId, open, ...props }: Omit<VersionsProps, "viewId"> & { viewId: string | null; open: boolean }) {
  if (!open || !viewId) return null;
  return <Versions {...props} viewId={viewId} />;
}
