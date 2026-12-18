"use client";

/**
 * The blackboard itself (spec 2797), shared by every OS view that offers it:
 * Web Desktop and Web Canvas (`BlackboardSurface`) and Electron Desktop
 * (`desktop/src/renderer/src/blackboard`). `useBlackboardBoard` runs the
 * board: the owner's space, the open view with its live data, the running
 * turn's draft and the owner's unsaved edits, compose turns, block actions,
 * selection, Undo, Versions, safe mode, publishing, forks of built-in blocks,
 * host ops from blocks (`view.open`, `view.back`, `state.set`, `toast`) and
 * chat views (the composer as the open Chat's input, its approvals as trust
 * prompts). `BlackboardFrame` draws it under
 * the host layer. A surface adds only what it owns (its Settings, its Chats,
 * its notification host) through the frame's props and `BlackboardHostProvider`;
 * the board's design and behaviour are the same everywhere.
 */
import { useMemo, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { BlockThemeProvider } from "@matrix-os/blocks";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import type { TalkProps } from "./chats/composer";
import { useChatSurface } from "./chats/useChatSurface";
import { useViewActions } from "./host/actions";
import { BoardViews, VersionsPanel } from "./host/BoardParts";
import { HostLayer } from "./host/HostLayer";
import { useOpenView } from "./host/open-view";
import { boardLook, safeModeView } from "./host/safe-mode";
import { useSafeMode } from "./host/SafeMode";
import { BLACKBOARD_CSS, BLACKBOARD_STYLE_ID } from "./host/styles";
import type { SystemPlaces } from "./host/SystemButton";
import type { ComposerModel } from "./host/types";
import { useBoardWidth, useSpace } from "./host/useBoard";
import { useBlackboardRuntime } from "./host/useBlackboardRuntime";
import { useHostOps } from "./host/useHostOps";
import { useBoardView } from "./host/useBoardView";
import { useOwnerBlocks } from "./host/useOwnerBlocks";
import { useStarter } from "./host/useStarter";
import { ConversationPanel } from "./select/Conversation";
import { NodeMenu } from "./select/NodeMenu";
import { useSelection } from "./select/store";
import { moveOps } from "./select/tree";
import { useForks } from "./select/useForks";
import { useComposerTarget } from "./select/useTarget";
import { useUndo } from "./select/useUndo";

const LOAD_FAILED = "Matrix could not load your board. Try again in a moment.";
const ACTION_FAILED = "That did not run. Try again in a moment.";

function alertOf(loadFailed: boolean, notice: string | null, actionFailed: boolean): string | null {
  if (loadFailed) return LOAD_FAILED;
  return notice ?? (actionFailed ? ACTION_FAILED : null);
}

const firstNotice = (...notices: Array<string | null>) => notices.find(Boolean) ?? null;

export function useBlackboardBoard(gatewayUrl: string) {
  const { space, loaded, failed } = useSpace(gatewayUrl);
  const runtime = useBlackboardRuntime(gatewayUrl);
  const { doc, compose } = runtime;
  const openedId = useOpenView((state) => state.opened?.viewId ?? null);
  const board = useBoardView(gatewayUrl, runtime, { loaded, viewId: openedId ?? space?.home ?? null });
  const target = useComposerTarget(board.view);
  const width = useBoardWidth();
  const [model, setModel] = useState<ComposerModel>("auto");
  const phase = useStore(compose.store, (state) => state.phase);
  const ask = useStore(compose.store, (state) => state.ask);
  const trust = useStore(compose.store, (state) => state.trust);
  const clearSelection = useSelection((state) => state.clear);
  const safe = useSafeMode((state) => state.active);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [conversationOpen, setConversationOpen] = useState(false);
  const undo = useUndo(gatewayUrl, compose, doc, space);
  const ownerBlocks = useOwnerBlocks(gatewayUrl);
  const forks = useForks(gatewayUrl, compose, doc);
  const hostOps = useHostOps(space, doc);
  // Only a saved view runs actions: a running turn's draft is not stored yet.
  const actions = useViewActions(gatewayUrl, board.drafted ? null : board.editable, hostOps);
  const starter = useStarter(gatewayUrl);

  const publish = async (visibility: "link" | "gallery") => {
    if (!board.viewId) return;
    const outcome = await runtime.publish.view(board.viewId, visibility);
    if (outcome.kind === "published") compose.settle({ kind: "done", note: visibility === "link" ? `Published at ${outcome.url}` : "Shared to the gallery" });
    else if (outcome.kind === "failed") compose.settle({ kind: "error", message: outcome.message });
  };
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
  const { theme, composer } = boardLook(space, safe);
  const talk: TalkProps = { phase, onSubmit: send, context: target.label, onClearContext: clearSelection, onUndo: forks.undo ?? undo.undo };
  // While a chat view is open the composer is its Chat's input, unless a block is picked to change.
  const chats = useChatSurface({
    gatewayUrl, viewId: board.viewId, view: board.view, editable: board.editable, results: board.results, doc,
    picking: target.nodeId !== null, talk, compose: { trust, answerTrust: (id, answer) => compose.answerTrust(id, answer) },
  });
  return {
    gatewayUrl, loaded, failed, runtime, board, target, width, model, setModel, ask, safe,
    versionsOpen, setVersionsOpen, conversationOpen, setConversationOpen, ownerBlocks, forks, actions, starter, move, view, theme, composer, chats,
    /** Publishes the open view; left out while there is no saved view (a running turn's draft is not stored). */
    publish: board.viewId && !board.drafted ? (visibility: "link" | "gallery") => void publish(visibility) : undefined,
    /** A notice a view asked the host to draw (`toast`), for a few seconds. */
    toast: hostOps.toast,
    /** The board's message for the owner, if any. */
    alert: firstNotice(alertOf(failed || board.failed, board.notice, actions.failed), starter.notice, chats.notice),
  };
}

export type BlackboardBoardState = ReturnType<typeof useBlackboardBoard>;

export interface BlackboardFrameProps {
  board: BlackboardBoardState;
  /** Runs owner-made blocks in their sandboxed frame; where false they keep their box and say where they run. */
  ownerBlockFrames: boolean;
  /** The Settings view on Web: the view to draw, its frame and its protected panel. */
  settings?: { view: BlackboardView | null; open: boolean; panel: ReactNode; wrap(views: ReactNode): ReactNode };
  /** The system button's places; the board's own (Chats, Settings view, Home) by default. */
  places?: SystemPlaces;
  /** The surface's notification host, drawn after the board. */
  notice?: ReactNode;
}

const sameView = (views: ReactNode) => views;

export function BlackboardFrame({ board, ownerBlockFrames, settings, places, notice }: BlackboardFrameProps) {
  const { gatewayUrl, loaded, failed, runtime, target, safe, theme, composer, chats } = board;
  const drawn = settings ?? { view: board.view, open: false, panel: null, wrap: sameView };
  return (
    <BlockThemeProvider theme={theme}>
      <style href={BLACKBOARD_STYLE_ID} precedence="medium">{BLACKBOARD_CSS}</style>
      <main aria-label="Blackboard" className="absolute inset-0" aria-busy={!loaded && !failed}>
        <HostLayer
          settings={composer}
          empty={board.view === null && !drawn.open}
          views={<BoardViews view={drawn.view} wrap={drawn.wrap} results={board.board.results} width={board.width} drafted={board.board.drafted} selectedId={target.outlined}
            onAction={board.actions.act} owner={safe ? undefined : { blocks: board.ownerBlocks, theme, gatewayUrl, framed: ownerBlockFrames }} />}
          onStarter={board.starter.choose}
          onSuggestedApp={board.starter.chooseApp}
          starting={board.starter.busy}
          menu={<NodeMenu view={board.view} editable={board.board.editable} onMove={board.move} forks={safe ? undefined : board.forks} />}
          {...chats.talk}
          model={board.model}
          onModelChange={board.setModel}
          onStop={() => void runtime.compose.stop()}
          ask={board.ask}
          onAnswer={(questionId, answer) => void runtime.compose.answer(questionId, answer)}
          trust={chats.trust}
          onTrustAnswer={chats.onTrustAnswer}
          places={places ?? chats.places}
          onVersions={board.board.viewId ? () => board.setVersionsOpen(true) : undefined}
          onConversation={board.board.viewId ? () => board.setConversationOpen(true) : undefined}
          onPublish={board.publish}
          panel={<>
            {drawn.panel}
            <VersionsPanel gatewayUrl={gatewayUrl} viewId={board.board.viewId} open={board.versionsOpen} onClose={() => board.setVersionsOpen(false)} onRestored={() => runtime.doc.refresh()} />
            <ConversationPanel gatewayUrl={gatewayUrl} viewId={board.board.viewId} open={board.conversationOpen} onClose={() => board.setConversationOpen(false)} />
          </>}
        />
      </main>
      {notice}
    </BlockThemeProvider>
  );
}
