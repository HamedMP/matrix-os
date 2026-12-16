"use client";

/**
 * The blackboard as the third Web OS view (spec 2797). Rendered by ShellHome in
 * place of Desktop while the mode is "blackboard" and the gateway gate is open.
 * Draws the owner's board under the host layer: the empty board for a new
 * owner, otherwise the open view with its live data, the running turn's draft
 * and the owner's unsaved edits. The composer starts compose turns that change
 * the board; "Change with Matrix" on a block makes it the composer's target.
 */
import { useState } from "react";
import { useStore } from "zustand";
import { BlockThemeProvider } from "@matrix-os/blocks";
import type { ComposerSettings } from "@matrix-os/contracts/blackboard";
import { ShellNotificationCard } from "@/components/ShellNotificationCard";
import { ShellNotificationPortal } from "@/components/ShellNotificationPortal";
import { ShellNotificationStack } from "@/components/ShellNotificationStack";
import { HostLayer } from "./host/HostLayer";
import { Renderer } from "./host/Renderer";
import { BLACKBOARD_CSS, BLACKBOARD_STYLE_ID } from "./host/styles";
import type { ComposerModel } from "./host/types";
import { useBoardWidth, useSpace } from "./host/useBoard";
import { useBlackboardRuntime } from "./host/useBlackboardRuntime";
import { useBoardView } from "./host/useBoardView";
import { NodeMenu } from "./select/NodeMenu";
import { useSelection } from "./select/store";
import { moveOps } from "./select/tree";
import { useComposerTarget } from "./select/useTarget";

const DEFAULT_THEME = { preset: "night" } as const;
const DEFAULT_COMPOSER: ComposerSettings = { rest: "center", voice: "tap", model: "auto" };
const LOAD_FAILED = "Matrix could not load your board. Try again in a moment.";

export function BlackboardSurface({ gatewayUrl }: { gatewayUrl: string }) {
  const { space, loaded, failed } = useSpace(gatewayUrl);
  const runtime = useBlackboardRuntime(gatewayUrl);
  const { doc, compose } = runtime;
  const board = useBoardView(gatewayUrl, runtime, { loaded, viewId: space?.home ?? null });
  const target = useComposerTarget(board.view);
  const width = useBoardWidth();
  const [model, setModel] = useState<ComposerModel>("auto");
  const phase = useStore(compose.store, (state) => state.phase);
  const ask = useStore(compose.store, (state) => state.ask);
  const trust = useStore(compose.store, (state) => state.trust);
  const clearSelection = useSelection((state) => state.clear);

  const send = (text: string) => {
    const context = { ...(board.viewId ? { viewId: board.viewId } : {}), ...(target.nodeId ? { nodeIds: [target.nodeId] } : {}) };
    void compose.send({ text, context });
  };
  const move = (nodeId: string, delta: -1 | 1) => {
    const ops = board.editable ? moveOps(board.editable, nodeId, delta) : null;
    if (ops) doc.edit(ops, "Moved a block");
  };
  const view = board.view;
  const alert = failed || board.failed ? LOAD_FAILED : board.notice;

  return (
    <BlockThemeProvider theme={space?.theme ?? DEFAULT_THEME}>
      <style href={BLACKBOARD_STYLE_ID} precedence="medium">{BLACKBOARD_CSS}</style>
      <main aria-label="Blackboard" className="absolute inset-0" aria-busy={!loaded && !failed}>
        <HostLayer
          settings={space?.composer ?? DEFAULT_COMPOSER}
          empty={view === null}
          views={view ? (
            <Renderer
              view={view}
              results={board.results}
              width={width}
              drafted={board.drafted}
              selectedId={target.outlined}
              onNodeMenu={(nodeId, x, y) => useSelection.getState().openMenu({ viewId: view.id, nodeId, x, y })}
            />
          ) : null}
          menu={<NodeMenu view={view} editable={board.editable} onMove={move} />}
          phase={phase}
          model={model}
          onModelChange={setModel}
          onSubmit={send}
          onStop={() => void compose.stop()}
          context={target.label}
          onClearContext={clearSelection}
          ask={ask}
          onAnswer={(questionId, answer) => void compose.answer(questionId, answer)}
          trust={trust}
          onTrustAnswer={(id, answer) => compose.answerTrust(id, answer)}
        />
      </main>
      {/* Desktop is not mounted here, so the blackboard hosts the shared notification stack. */}
      <ShellNotificationStack>{null}</ShellNotificationStack>
      {alert ? (
        <ShellNotificationPortal>
          <ShellNotificationCard role="alert" className="bb-toast" data-tone="error">{alert}</ShellNotificationCard>
        </ShellNotificationPortal>
      ) : null}
    </BlockThemeProvider>
  );
}
