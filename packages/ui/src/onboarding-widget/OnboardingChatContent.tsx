"use client";

import { deriveOnboardingBubble, ONBOARDING_FREEFORM_MAX_CHARS, onboardingRunInFlight } from "@matrix-os/contracts";
import { useContext, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { OnboardingChatTarget } from "./chat-target.js";
import { AiMenu } from "./ai-panel.js";
import { composerEvent, placeholderFor } from "./task-input.js";
import type { OnboardingWidgetProps } from "./types.js";
import { useAppsVisit } from "./use-apps-visit.js";
import { useMenuFocus } from "./use-menu-focus.js";
import { ModelLine, WidgetBody } from "./widget-chrome.js";

function hasTaskChat({ state, runView }: OnboardingWidgetProps): boolean {
  if (!state.chatId || state.screen.kind !== "run") return false;
  return state.screen.phase === "failed" || (state.screen.phase === "running" && runView?.status !== "waiting");
}

/** The host keeps its original account, setup handlers and in-flight work across chat presentations. */
export function OnboardingChatContent(props: OnboardingWidgetProps) {
  const { state, actions, runView } = props;
  const target = useContext(OnboardingChatTarget);
  const [expanded, setExpanded] = useState(false);
  const [describeTask, setDescribeTask] = useState(false);
  const [draft, setDraft] = useState("");
  const apps = useAppsVisit(state.screen.kind === "apps", props.apps);
  const root = useRef<HTMLDivElement>(null);
  useMenuFocus(root, "ai", target !== null && expanded && state.ai?.step === "menu");
  if (!target) return null;
  const bubble = deriveOnboardingBubble(state, runView);
  const answer = state.screen.kind === "question" || state.screen.kind === "repo";
  const choosingTask = state.screen.kind === "tasks" && !state.ai;
  const customTask = choosingTask && describeTask;
  const handoff = (openChat: () => void) => {
    openChat();
    target.dismissOverlay();
  };
  const chatActions = { ...actions, openFullChat: () => handoff(actions.openFullChat), openResult: () => handoff(actions.openResult) };
  return createPortal(
    <div ref={root} className="mxo-chat-content ph-no-capture">
      <button type="button" className="mxo-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{bubble.title}</button>
      {expanded && <>
        <WidgetBody props={{ ...props, actions: chatActions }} apps={apps} runInFlight={onboardingRunInFlight(state)} />
        {hasTaskChat(props) && <button type="button" className="mxo-link" onClick={chatActions.openFullChat}>Open task chat</button>}
        {choosingTask && !describeTask && <button type="button" className="mxo-link" onClick={() => setDescribeTask(true)}>Describe a task</button>}
        {(customTask || answer) && !state.ai && <form className="mxo-composer" onSubmit={event => {
          event.preventDefault();
          if (!draft.trim()) return;
          actions.dispatch(composerEvent(state, draft.trim()));
          setDraft("");
          setDescribeTask(false);
        }}>
          <input aria-label={customTask ? "Task description" : placeholderFor(state)} placeholder={placeholderFor(state)} value={draft} maxLength={ONBOARDING_FREEFORM_MAX_CHARS} onChange={event => setDraft(event.target.value)} />
          <button type="submit" className="mxo-link" disabled={!draft.trim()}>{customTask ? "Start task" : "Continue"}</button>
        </form>}
        {state.ai?.step === "menu" && <AiMenu choice={props.activeAi} matrixAvailable={props.matrixAvailable} connected={props.connectedProviders} connectionLabels={props.connectionLabels} actions={actions} />}
        {(state.screen.kind === "tasks" || state.ai) && <ModelLine {...props} />}
      </>}
    </div>, target.element);
}
