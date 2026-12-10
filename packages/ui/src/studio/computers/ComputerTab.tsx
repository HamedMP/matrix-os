import { Activity, Plug, Terminal } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "../../Button.js";
import { MachineChip } from "../primitives/MachineChip.js";
import { ComputerIdentityMarkButton } from "./ComputerIdentityMarkButton.js";
import { Status } from "../primitives/Status.js";
import type { TreeComputer } from "../model/session-tree.js";
import { EmptyState } from "../shell/EmptyState.js";

function Card({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: React.ReactNode }) {
  return (
    <section className="st-overview-card" aria-label={title}>
      <h3 className="st-overview-card-title"><Icon aria-hidden strokeWidth={1.75} />{title}</h3>
      {children}
    </section>
  );
}

export interface ComputerTabProps {
  computer: TreeComputer | null;
  version?: string;
  ports?: number;
  onOpenSession?: (sessionId: string) => void;
  onReconnect?: () => void;
}

/**
 * Figma 3b.17 Computer in its own tab `3090:46188` (R21): health, ports and everything running there.
 * A computer that was removed reads "This computer was removed" with nothing else.
 */
export function ComputerTab({ computer, version, ports, onOpenSession, onReconnect }: ComputerTabProps) {
  if (!computer) return <EmptyState icon={Terminal} title="This computer was removed" description="Close this tab. Anything that ran there stopped showing here." />;
  const sessions = computer.projects.flatMap((project) => project.sessions.map((session) => ({ ...session, project: project.name })));
  const running = sessions.filter((s) => s.status === "working" || s.status === "needs-you");
  return (
    <div className="st-root st-overview">
      <header className="st-overview-head">
        <ComputerIdentityMarkButton computerId={computer.id} name={computer.label} />
        <MachineChip name={computer.label} kind={computer.kind} connection={computer.connection} stale={computer.stale} />
        <span className="st-row-meta">{computer.meta}{version ? ` · ${version}` : ""}</span>
        {computer.connection === "offline" && onReconnect ? <Button tone="studio" variant="outline" size="sm" onClick={onReconnect}>Reconnect</Button> : null}
      </header>
      <div className="st-overview-grid">
        <Card icon={Activity} title="Health">
          <p className="st-overview-line">{computer.connection === "connected" ? (computer.stale ? "Connected · data is stale" : "Connected") : computer.connection === "reconnecting" ? "Reconnecting" : "Offline"}</p>
        </Card>
        <Card icon={Plug} title="Ports">
          <p className="st-overview-line">{ports === undefined ? "Not reported yet" : ports === 0 ? "No open ports" : `${ports} open`}</p>
        </Card>
        <Card icon={Terminal} title={`Running here · ${running.length}`}>
          {sessions.length === 0 ? <p className="st-overview-line">Nothing running on {computer.label}.</p> : (
            <ul className="st-overview-list">
              {sessions.slice(0, 50).map((session) => (
                <li key={session.id}>
                  <button type="button" className="st-row" onClick={() => onOpenSession?.(session.id)}>
                    <Status status={session.status} />
                    <span className="st-row-label">{session.title}</span>
                    <span className="st-row-meta">{session.project}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
