import { Cloud, Laptop, Server } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@matrix-os/ui";
import { localComputerLabel, Pill, Titlebar } from "@matrix-os/ui/studio";

interface ChoiceProps { icon: LucideIcon; title: string; body: string; note: string; badge?: string; onClick: () => void }

function Choice({ icon: Icon, title, body, note, badge, onClick }: ChoiceProps) {
  return (
    <button type="button" className="st-welcome-choice" onClick={onClick}>
      <span className="st-empty-glyph" aria-hidden><Icon strokeWidth={1.75} /></span>
      <span className="st-welcome-choice-text">
        <span className="st-welcome-choice-title">{title}{badge ? <Pill tone="brand">{badge}</Pill> : null}</span>
        <span className="st-welcome-choice-body">{body}</span>
        <span className="st-welcome-choice-note">{note}</span>
      </span>
    </button>
  );
}

export interface WelcomeProps {
  version?: string;
  platform: string;
  onUseThisMac: () => void;
  onAddSsh: () => void;
  onGetMatrixComputer: () => void;
  onSignIn: () => void;
}

/** Figma 3a.1 Welcome `3040:5965` / 4.6 Dark welcome `3064:24559`. Only the third choice asks for an account (R31). */
export function Welcome({ version, platform, onUseThisMac, onAddSsh, onGetMatrixComputer, onSignIn }: WelcomeProps) {
  const local = localComputerLabel(platform);
  return (
    <div className="st-root st-welcome">
      <Titlebar signedIn={false} trafficLights={/darwin|mac/i.test(platform) ? "native" : "none"} />
      <main className="st-welcome-body" aria-labelledby="st-welcome-title">
        <h1 id="st-welcome-title" className="st-welcome-title">Welcome to Matrix</h1>
        <p className="st-welcome-lede">Run terminals and agents on this {local === "This Mac" ? "Mac" : "computer"}, your own servers or a Matrix computer. No account needed to start.</p>
        <div className="st-welcome-choices">
          <Choice icon={Laptop} title={local === "This Mac" ? "Use this Mac" : "Use this computer"} badge="Fastest" body="Start now. Terminals and agents run here; projects stay on disk." note="No account · works offline" onClick={onUseThisMac} />
          <Choice icon={Server} title="Add an SSH server" body="Bring your own machine. Matrix connects with your SSH setup and installs a small host agent." note={`No account · your keys stay on ${local.toLowerCase()}`} onClick={onAddSsh} />
          <Choice icon={Cloud} title="Get a Matrix computer" body="A free Matrix cloud computer that sleeps after 6 hours idle, with starter AI credit." note="Needs an account" onClick={onGetMatrixComputer} />
        </div>
        <p className="st-welcome-foot">
          Already use Matrix? <Button tone="studio" variant="ghost" size="sm" onClick={onSignIn}>Sign in</Button>
        </p>
        <p className="st-welcome-foot">You can add more computers any time from the status bar.{version ? ` · Matrix ${version}` : ""}</p>
      </main>
    </div>
  );
}
