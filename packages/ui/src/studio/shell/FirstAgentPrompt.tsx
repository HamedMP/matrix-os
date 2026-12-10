import { Download, Play } from "lucide-react";
import { MASCOT_HEADS } from "@matrix-os/brand";
import { Button } from "../../Button.js";
import { AgentMark } from "../primitives/AgentMark.js";
import type { AgentMarkKind } from "../primitives/primitive-model.js";

export interface FirstAgentOption {
  id: AgentMarkKind;
  label: string;
  installed: boolean;
}

export interface FirstAgentPromptProps {
  /** "This computer", "build-server". */
  computerLabel: string;
  /** The line under the title, e.g. "Runs free on this computer. Sign in for cloud sync." */
  description: string;
  agents: readonly FirstAgentOption[];
  onStart(id: AgentMarkKind): void;
  /** Only hosts that can install in a visible terminal pass this; without it a missing agent just says so. */
  onInstall?(id: AgentMarkKind): void;
  onDismiss(): void;
  /** The agent being started; its row's button is busy and the others wait. */
  starting?: AgentMarkKind | null;
}

/**
 * Figma L3.1 First terminal · start your first agent `3183:122875`: a corner card over the first terminal
 * (overlays, never shifts the pane). Installed agents start in a new tab; missing ones offer Install only
 * when the host can run it visibly.
 */
export function FirstAgentPrompt({ computerLabel, description, agents, onStart, onInstall, onDismiss, starting = null }: FirstAgentPromptProps) {
  return (
    <section className="st-first-agent" aria-labelledby="st-first-agent-title" data-studio-nav="">
      <header className="st-first-agent-head">
        <img className="st-first-agent-mascot" src={MASCOT_HEADS.cream.src} alt="" aria-hidden="true" width={48} height={48} draggable={false} />
        <div>
          <h2 id="st-first-agent-title" className="st-first-agent-title">Start your first agent</h2>
          <p className="st-first-agent-desc">{description}</p>
        </div>
      </header>
      <ul className="st-first-agent-list">
        {agents.map((agent) => (
          <li key={agent.id} className="st-first-agent-row">
            <AgentMark agent={agent.id} />
            <span className="st-first-agent-text">
              <span className="st-first-agent-name">{agent.label}</span>
              <span className="st-first-agent-sub">{agent.installed ? `Installed on ${computerLabel}` : "Not installed"}</span>
            </span>
            {agent.installed ? (
              <Button tone="studio" variant="primary" size="sm" aria-label={`Start ${agent.label}`} aria-busy={starting === agent.id}
                disabled={starting !== null} onClick={() => onStart(agent.id)}>
                <Play aria-hidden />{starting === agent.id ? "Starting…" : "Start"}
              </Button>
            ) : onInstall ? (
              <Button tone="studio" variant="outline" size="sm" aria-label={`Install ${agent.label}`} disabled={starting !== null} onClick={() => onInstall(agent.id)}>
                <Download aria-hidden />Install
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <footer className="st-first-agent-foot">
        <span>Or type an agent name in the terminal.</span>
        <Button tone="studio" variant="ghost" size="sm" onClick={onDismiss}>Not now</Button>
      </footer>
    </section>
  );
}
