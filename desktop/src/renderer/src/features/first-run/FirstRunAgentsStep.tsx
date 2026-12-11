import { Button } from "@matrix-os/ui";
import { Pill, type FirstAgentOption } from "@matrix-os/ui/studio";
import { HerdrAgentMark } from "@matrix-os/ui/terminal/herdr-agent-mark";
import "./first-run-agents.css";

export function FirstRunAgentsStep({ computerLabel, agents, onSkip }: {
  computerLabel: string;
  agents: readonly FirstAgentOption[] | null;
  onSkip(): void;
}) {
  return (
    <div className="st-setup-agents">
      <section className="st-setup-agents-card" aria-label="Coding agent setup">
        <header className="st-setup-agents-header">
          <h1>Coding agents on {computerLabel}</h1>
          <Button tone="studio" variant="ghost" size="sm" onClick={onSkip}>Skip setup</Button>
        </header>
        <p>These are the coding agents Matrix found on this computer.</p>
        {agents ? (
          <ul aria-label="Coding agents">
            {agents.map((agent) => (
              <li key={agent.id}>
                <HerdrAgentMark agent={agent.id} decorative />
                <span className="st-setup-agent-name">{agent.label}</span>
                <Pill tone={agent.installed ? "done" : "neutral"}>{agent.installed ? "Installed" : "Missing"}</Pill>
              </li>
            ))}
          </ul>
        ) : <p role="status">Agent availability appears when this computer responds.</p>}
        <footer><Button tone="studio" variant="outline" size="sm" onClick={onSkip}>Later</Button></footer>
      </section>
    </div>
  );
}
