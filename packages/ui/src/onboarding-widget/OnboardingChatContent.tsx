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

/** The host keeps its original account, setup handlers and in-flight work across chat presentations. */
export function OnboardingChatContent(props: OnboardingWidgetProps) {
  const { state, actions, runView } = props;
  const target = useContext(OnboardingChatTarget);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState("");
  const apps = useAppsVisit(state.screen.kind === "apps", props.apps);
  const root = useRef<HTMLDivElement>(null);
  useMenuFocus(root, "ai", target !== null && expanded && state.ai?.step === "menu");
  if (!target) return null;
  const bubble = deriveOnboardingBubble(state, runView);
  const answer = state.screen.kind === "question" || state.screen.kind === "repo";
  return createPortal(
    <div ref={root} className="mxo-chat-content ph-no-capture">
      <button type="button" className="mxo-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{bubble.title}</button>
      {expanded && <>
        <WidgetBody props={props} apps={apps} runInFlight={onboardingRunInFlight(state)} />
        {answer && !state.ai && <form className="mxo-composer" onSubmit={event => {
          event.preventDefault();
          if (!draft.trim()) return;
          actions.dispatch(composerEvent(state, draft.trim()));
          setDraft("");
        }}>
          <input aria-label={placeholderFor(state)} placeholder={placeholderFor(state)} value={draft} maxLength={ONBOARDING_FREEFORM_MAX_CHARS} onChange={event => setDraft(event.target.value)} />
          <button type="submit" className="mxo-link" disabled={!draft.trim()}>Continue</button>
        </form>}
        {state.ai?.step === "menu" && <AiMenu choice={props.activeAi} matrixAvailable={props.matrixAvailable} connected={props.connectedProviders} connectionLabels={props.connectionLabels} actions={actions} />}
        {(state.screen.kind === "tasks" || state.ai) && <ModelLine {...props} />}
      </>}
    </div>, target);
}
