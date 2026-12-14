import { PanelsTopLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../../../Button";
import { PlaceBar, type PlaceBarProps } from "./PlaceBar";

export function Workspace({ bar, main, page, inline, rightPanel, onEngage }: {
  bar: PlaceBarProps; main: ReactNode; page?: ReactNode; inline?: ReactNode; rightPanel?: ReactNode; onEngage: () => void;
}) {
  const showingPage = page != null;
  return <main className="st-lib-work" id="st-lib-workspace" tabIndex={-1}>
    <div className="st-lib-card">
      <PlaceBar {...bar} />
      <div className="st-lib-workspace" onPointerDownCapture={onEngage} onFocusCapture={onEngage}>
        {inline}
        <div className="st-lib-engine" hidden={showingPage} inert={showingPage}>{main}</div>
        {showingPage && <div className="st-lib-page">{page}</div>}
      </div>
    </div>
    {rightPanel}
  </main>;
}

export function NoOpenTabs({ onSearch, onNew }: {
  onSearch: (anchor: HTMLElement) => void; onNew: (anchor: HTMLElement) => void;
}) {
  return <div className="st-lib-empty">
    <PanelsTopLeft size={32} aria-hidden />
    <h2>No open tabs</h2>
    <p>Open a session from any computer or start a new one.</p>
    <Button tone="studio" onClick={event => onSearch(event.currentTarget)}>Browse sessions</Button>
    <Button tone="studio" variant="ghost" onClick={event => onNew(event.currentTarget)}>New session</Button>
  </div>;
}
