import { useState } from "react";
import { ATTACH_STATE_COPY, ERROR_COPY, MISSING_API, NO_TABS, TAB_STATUS_COPY, workspaceName } from "./copy";
import type { MatrixOs, MatrixTerminal, Tab } from "./matrix-os";
import { TerminalPane } from "./TerminalPane";
import { useTerminals } from "./use-terminals";

const keyOf = ({ ref }: Tab) => `${ref.workspaceId}:${ref.tabId}`;

export default function App() {
  const { os, terminal } = window.MatrixOS ?? {};
  if (!os || !terminal) return <Blocked text={MISSING_API} />;
  return <TerminalApp os={os} terminal={terminal} />;
}

function Blocked({ text, onRetry }: { text: string; onRetry?(): void }) {
  return (
    <main className="blocked">
      <h1>Terminal Lite</h1>
      <p role="alert">{text}</p>
      {onRetry && <button type="button" className="button primary" onClick={onRetry}>Try again</button>}
    </main>
  );
}

function TerminalApp({ os, terminal }: { os: MatrixOs; terminal: MatrixTerminal }) {
  const { workspaces, error, live, attachState, retry } = useTerminals(os, terminal);
  /** Kept by value: an open terminal stays on screen after it leaves the list. */
  const [selected, setSelected] = useState<Tab | null>(null);

  function leave(): void {
    setSelected(null);
    // The owner may have answered the approval prompt since the list loaded.
    retry();
  }

  // Final for this document: nothing here works until the app is loaded again.
  if (error === "conflict") return <Blocked text={ERROR_COPY.conflict} />;
  if (!workspaces) {
    if (error) return <Blocked text={ERROR_COPY[error]} {...(error === "undeclared" || error === "denied" ? {} : { onRetry: retry })} />;
    return <main className="blocked"><p role="status">Loading terminals</p></main>;
  }

  const filled = workspaces.filter(({ tabs }) => tabs.length > 0);
  const selectedKey = selected && keyOf(selected);
  return (
    <main className="app" data-open={selected !== null}>
      <nav className="list" aria-label="Terminals">
        <h1>Terminals</h1>
        {(error || !live) && (
          <div className="list-note">
            <p role="alert">{error ? ERROR_COPY[error] : "This list stopped updating."}</p>
            <button type="button" className="button" onClick={retry}>Refresh</button>
          </div>
        )}
        {!selected && attachState !== "available" && <p className="note">{ATTACH_STATE_COPY[attachState]}</p>}
        {filled.length === 0 && <p className="note">{NO_TABS}</p>}
        {filled.map((workspace) => (
          <section key={workspace.id} aria-label={workspaceName(workspace)}>
            <h2>{workspaceName(workspace)}</h2>
            <ul>
              {workspace.tabs.map((tab) => (
                <li key={keyOf(tab)}>
                  <button type="button" className="row" aria-current={keyOf(tab) === selectedKey} onClick={() => { setSelected(tab); }}>
                    <span className="name">{tab.name}</span>
                    <span className="state">{TAB_STATUS_COPY[tab.status]}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      {selected
        ? <TerminalPane key={selectedKey} terminal={terminal} terminalRef={selected.ref} name={selected.name} onLeave={leave} />
        : <section className="pane idle"><p>Choose a terminal to open it.</p></section>}
    </main>
  );
}
