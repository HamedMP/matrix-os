"use client";

/**
 * The blackboard as the third Web OS view (spec 2797). Rendered by ShellHome in
 * place of Desktop while the mode is "blackboard" and the gateway gate is open.
 * Draws the owner's board under the host layer: the empty board for a new
 * owner, otherwise the open view with its live data, the running turn's draft
 * and the owner's unsaved edits. The composer starts compose turns that change
 * the board; "Change with Matrix" on a block makes it the composer's target.
 * Recovery is host-drawn: Undo after each saved turn, Versions from the
 * system button, and safe mode, which draws the board with the default theme
 * and composer and without owner-made blocks. A block's event runs its node's
 * own action on the gateway (`host/actions.ts`); a risky one opens the trust
 * prompt instead.
 */
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { BlockThemeProvider } from "@matrix-os/blocks";
import { ShellNotificationCard } from "@/components/ShellNotificationCard";
import { ShellNotificationPortal } from "@/components/ShellNotificationPortal";
import { ShellNotificationStack } from "@/components/ShellNotificationStack";
import { useViewActions } from "./host/actions";
import { HostAppFrames } from "./host/AppFrames";
import { HostLayer } from "./host/HostLayer";
import { Renderer } from "./host/Renderer";
import { DEFAULT_COMPOSER, DEFAULT_THEME, safeModeView } from "./host/safe-mode";
import { useSafeMode } from "./host/SafeMode";
import { BLACKBOARD_CSS, BLACKBOARD_STYLE_ID } from "./host/styles";
import type { ComposerSettings, Theme } from "@matrix-os/contracts/blackboard";
import type { ComposerModel } from "./host/types";
import { useBoardWidth, useSpace } from "./host/useBoard";
import { useBlackboardRuntime } from "./host/useBlackboardRuntime";
import { useBoardView } from "./host/useBoardView";
import { useOwnerBlocks } from "./host/useOwnerBlocks";
import { useStarter } from "./host/useStarter";
import { NodeMenu } from "./select/NodeMenu";
import { useSelection } from "./select/store";
import { moveOps } from "./select/tree";
import { useComposerTarget } from "./select/useTarget";
import { useUndo } from "./select/useUndo";
import { Versions } from "./select/Versions";

const LOAD_FAILED = "Matrix could not load your board. Try again in a moment.";
const ACTION_FAILED = "That did not run. Try again in a moment.";

/** Safe mode draws the Matrix default theme and composer, whatever the space says. */
function lookOf(safe: boolean, space: { theme?: Theme; composer?: ComposerSettings } | null) {
  if (safe || !space) return { theme: DEFAULT_THEME, composer: DEFAULT_COMPOSER };
  return { theme: space.theme ?? DEFAULT_THEME, composer: space.composer ?? DEFAULT_COMPOSER };
}

function alertOf(loadFailed: boolean, notice: string | null, actionFailed: boolean): string | null {
  if (loadFailed) return LOAD_FAILED;
  return notice ?? (actionFailed ? ACTION_FAILED : null);
}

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
  const safe = useSafeMode((state) => state.active);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const undo = useUndo(gatewayUrl, compose, doc, space);
  const ownerBlocks = useOwnerBlocks(gatewayUrl);
  // Only a saved view runs actions: a running turn's draft is not stored yet.
  const actions = useViewActions(gatewayUrl, board.drafted ? null : board.editable);
  const starter = useStarter(gatewayUrl);

  const send = (text: string) => {
    undo.remember(space);
    const context = { ...(board.viewId ? { viewId: board.viewId } : {}), ...(target.nodeId ? { nodeIds: [target.nodeId] } : {}) };
    void compose.send({ text, context });
  };
  const move = (nodeId: string, delta: -1 | 1) => {
    const ops = board.editable ? moveOps(board.editable, nodeId, delta) : null;
    if (ops) doc.edit(ops, "Moved a block");
  };
  const view = useMemo(() => (safe ? safeModeView(board.view) : board.view), [safe, board.view]);
  const { theme, composer } = lookOf(safe, space);
  const alert = alertOf(failed || board.failed, board.notice ?? starter.notice, actions.failed);

  return (
    <BlockThemeProvider theme={theme}>
      <style href={BLACKBOARD_STYLE_ID} precedence="medium">{BLACKBOARD_CSS}</style>
      <main aria-label="Blackboard" className="absolute inset-0" aria-busy={!loaded && !failed}>
        <HostLayer
          settings={composer}
          empty={view === null}
          views={view ? (
            <HostAppFrames>
              <Renderer
                view={view}
                results={board.results}
                width={width}
                drafted={board.drafted}
                selectedId={target.outlined}
                onNodeMenu={(nodeId, x, y) => useSelection.getState().openMenu({ viewId: view.id, nodeId, x, y })}
                onAction={actions.act}
                owner={safe ? undefined : { blocks: ownerBlocks, theme, gatewayUrl }}
              />
            </HostAppFrames>
          ) : null}
          onStarter={starter.choose}
          starting={starter.busy}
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
          onUndo={undo.undo}
          onVersions={board.viewId ? () => setVersionsOpen(true) : undefined}
          panel={versionsOpen && board.viewId ? (
            <Versions gatewayUrl={gatewayUrl} viewId={board.viewId} onClose={() => setVersionsOpen(false)} onRestored={() => doc.refresh()} />
          ) : null}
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
