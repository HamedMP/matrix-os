import { Cloud, Laptop, Server } from "lucide-react";
import type { CSSProperties } from "react";
import type { LucideIcon } from "lucide-react";
import { desktopPalette } from "@matrix-os/brand";
import { localComputerLabel, Pill, Titlebar } from "@matrix-os/ui/studio";
import matrixLogoUrl from "../../assets/matrix-logo.svg";

interface ChoiceProps { icon: LucideIcon; title: string; body: string; note: string; badge?: string; recommended?: boolean; onClick: () => void }

/** Figma "Choice / …" (3a.1): icon tile with the pill at the row's end, then title, body and meta. */
function Choice({ icon: Icon, title, body, note, badge, recommended, onClick }: ChoiceProps) {
  return (
    <button type="button" className="st-welcome-choice" data-recommended={recommended ? "true" : undefined} onClick={onClick}>
      <span className="st-welcome-choice-row">
        <span className="st-welcome-choice-icon" aria-hidden><Icon strokeWidth={1.75} /></span>
        {badge ? <Pill>{badge}</Pill> : null}
      </span>
      <span className="st-welcome-choice-title">{title}</span>
      <span className="st-welcome-choice-body">{body}</span>
      <span className="st-welcome-choice-note">{note}</span>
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

// The canonical rabbit (Figma "Logo / Rabbit mark", Forest) in light; Studio's primary text color in dark.
const markStyle = { "--st-welcome-mark-light": desktopPalette.forest, maskImage: `url(${matrixLogoUrl})`, WebkitMaskImage: `url(${matrixLogoUrl})` } as CSSProperties;

/** Figma 3a.1 Welcome `3040:5965` / 4.6 Dark welcome `3064:24559`. Only the third choice asks for an account (R31). */
export function Welcome({ version, platform, onUseThisMac, onAddSsh, onGetMatrixComputer, onSignIn }: WelcomeProps) {
  const local = localComputerLabel(platform);
  return (
    <div className="st-root st-welcome">
      <Titlebar signedIn={false} trafficLights={/darwin|mac/i.test(platform) ? "native" : "none"} />
      <main className="st-welcome-body" aria-labelledby="st-welcome-title">
        <span className="st-welcome-mark" role="img" aria-label="Matrix" style={markStyle} />
        <div className="st-welcome-heading">
          <h1 id="st-welcome-title" className="st-welcome-title">Welcome to Matrix</h1>
          <p className="st-welcome-lede">Pick where to run.</p>
        </div>
        <div className="st-welcome-choices" role="group" aria-label="Where to run">
          <Choice icon={Laptop} title={local === "This Mac" ? "Use this Mac" : "Use this computer"} badge="Fastest" recommended body="Local terminals and files." note="No account · works offline" onClick={onUseThisMac} />
          <Choice icon={Server} title="Add an SSH server" body="Connect via SSH." note="No account · local keys" onClick={onAddSsh} />
          <Choice icon={Cloud} title="Get a Matrix computer" body="Free cloud computer · starter credit." note="Account · always on from $20/mo" onClick={onGetMatrixComputer} />
        </div>
        <p className="st-welcome-signin">
          Already use Matrix? <button type="button" className="st-welcome-signin-btn" onClick={onSignIn}>Sign in</button>
        </p>
      </main>
      <footer className="st-welcome-footer">
        <span>{version ? `Matrix ${version}` : "Matrix"}</span>
        <span>Add more computers anytime.</span>
      </footer>
    </div>
  );
}
