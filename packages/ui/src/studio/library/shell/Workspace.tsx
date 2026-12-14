import { PanelsTopLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../../../Button";
import { Cut, Row } from "../ui";
import { PlaceBar, type PlaceBarProps } from "./PlaceBar";
import { placeId, PlaceMark, type PlaceRow } from "./Places";

export function Workspace({ bar, main, page, inline, rightPanel, onEngage, location, onPlace, appContent, appDetails }: {
  bar: PlaceBarProps; main: ReactNode; page?: ReactNode; inline?: ReactNode; rightPanel?: ReactNode; onEngage: () => void;
  location: readonly PlaceRow[]; onPlace: (row: PlaceRow) => void;
  appContent?: ReactNode; appDetails?: ReactNode;
}) {
  const showingPage = page != null;
  return <main className="st-lib-work" id="st-lib-workspace" tabIndex={-1}>
    <div className="st-lib-card">
      <PlaceBar {...bar} />
      <div className="st-lib-workspace" onPointerDownCapture={onEngage} onFocusCapture={onEngage}>
        {inline}
        <div className="st-lib-engine" hidden={showingPage} inert={showingPage}>
          {location.length > 0 && <nav className="st-lib-breadcrumb" aria-label="Session location">
            {location.map((row, index) => <span key={placeId(row)}>
              {index > 0 && <span aria-hidden="true">/</span>}
              <Row onClick={() => onPlace(row)} title={row.label}><PlaceMark row={row} /><Cut>{row.label}</Cut></Row>
            </span>)}
          </nav>}
          <div className="st-lib-engine-row">
            <div className="st-lib-engine-main" hidden={appContent != null} inert={appContent != null}>{main}</div>
            {appContent}
            {appDetails}
          </div>
        </div>
        {showingPage && <div className="st-lib-page">{page}</div>}
      </div>
    </div>
    {!appDetails && rightPanel}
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
