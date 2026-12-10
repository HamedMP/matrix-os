import type { KeyboardEvent, ReactNode } from "react";
import { Check } from "lucide-react";
import { AgentMark } from "../../studio/primitives/AgentMark.js";
import { InfoTip } from "../../studio/primitives/InfoTip.js";
import { Pill } from "../../studio/primitives/Pill.js";
import type { AgentMarkKind } from "../../studio/primitives/primitive-model.js";
import "./chat-run-on-menu.css";

export interface ChatRunOnComputer {
  id: string;
  name: string;
  /** Harness labels this computer can run ("Claude · Codex · Pi"). */
  harnesses: string[];
  /** The host's computer mark (Studio ComputerMark); omitted, a neutral tile. */
  mark?: ReactNode;
  /** Why it can't be chosen now ("Offline", "Update needed", "Start a new chat to switch"). */
  disabledReason?: string;
}

export type ChatRunOnLoginState = "signed_in" | "token_shared" | "sign_in";

export interface ChatRunOnHarness {
  id: string;
  name: string;
  agent?: AgentMarkKind;
  state: ChatRunOnLoginState;
  /** Offered for "sign_in": starts that harness's login on this computer. */
  onSignIn?: () => void;
}

export interface ChatRunOnMenuProps {
  computers: ChatRunOnComputer[];
  selectedId?: string;
  onSelect: (computerId: string) => void;
  /** This computer's harness logins (WS-15 93.6 projection). */
  localHarnesses?: ChatRunOnHarness[];
  /** The local computer's name in the section heading ("this computer"). */
  localLabel?: string;
}

const LOGIN_PILL: Record<ChatRunOnLoginState, { tone: "done" | "info" | "needs-you"; label: string }> = {
  signed_in: { tone: "done", label: "Signed in here" },
  token_shared: { tone: "info", label: "Token shared" },
  sign_in: { tone: "needs-you", label: "Sign in here" },
};

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const options = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])') ?? []);
  const index = options.indexOf(event.currentTarget);
  if (index < 0 || options.length === 0) return;
  event.preventDefault();
  options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]?.focus();
}

/**
 * Figma 93.5 Run on popover (`3509:249634`): which computer a chat runs on, and the harness logins on this one.
 * Presentational; the host owns the composer trigger, the ComputerBinding and the login projection.
 */
export function ChatRunOnMenu({ computers, selectedId, onSelect, localHarnesses = [], localLabel = "this computer" }: ChatRunOnMenuProps) {
  const heading = `Harnesses on ${localLabel}`;
  return (
    <div className="st-runon">
      <p className="st-runon-overline" aria-hidden>Run on</p>
      <div role="listbox" aria-label="Run on" className="st-runon-list">
        {computers.map((computer) => {
          const selected = computer.id === selectedId;
          const disabled = Boolean(computer.disabledReason);
          const sub = computer.disabledReason ?? computer.harnesses.join(" · ");
          return (
            <div key={computer.id} role="option" tabIndex={disabled ? -1 : 0} aria-selected={selected} aria-disabled={disabled || undefined}
              aria-label={`${computer.name}${sub ? `, ${sub}` : ""}`} className="st-runon-computer"
              onClick={() => { if (!disabled) onSelect(computer.id); }}
              onKeyDown={(event) => {
                if ((event.key === "Enter" || event.key === " ") && !disabled) { event.preventDefault(); onSelect(computer.id); return; }
                moveFocus(event);
              }}>
              <span className="st-runon-mark" aria-hidden>{computer.mark ?? <span className="st-runon-mark-fallback" />}</span>
              <span className="st-runon-text">
                <span className="st-runon-name">{computer.name}</span>
                {sub ? <span className="st-runon-sub">{sub}</span> : null}
              </span>
              {selected ? <Check className="st-runon-check" aria-hidden strokeWidth={2} /> : null}
            </div>
          );
        })}
      </div>
      {localHarnesses.length > 0 ? (
        <div role="group" aria-label={heading} className="st-runon-harnesses">
          <div className="st-runon-section">
            <span className="st-runon-overline" aria-hidden>{heading}</span>
            <InfoTip label={`About ${heading.toLowerCase()}`}>Logins stay on this computer. Matrix uses them in place and never copies them off it.</InfoTip>
          </div>
          {localHarnesses.map((harness) => {
            const pill = LOGIN_PILL[harness.state];
            return (
              <div key={harness.id} className="st-runon-harness">
                {harness.agent ? <AgentMark agent={harness.agent} /> : <span className="st-runon-mark-fallback" aria-hidden />}
                <span className="st-runon-harness-name">{harness.name}</span>
                {harness.state === "sign_in" && harness.onSignIn ? (
                  <button type="button" className="st-runon-signin" aria-label={`Sign in to ${harness.name} here`} onClick={harness.onSignIn}>
                    <Pill tone={pill.tone}>{pill.label}</Pill>
                  </button>
                ) : <Pill tone={pill.tone}>{pill.label}</Pill>}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
