import { useCallback, useState } from "react";
import { ATTACH_STATE_COPY, ERROR_COPY, MISSING_API, NO_TABS, TAB_STATUS_COPY, workspaceName } from "./copy";
import type { MatrixOs, MatrixTerminal, Tab, Workspace } from "./matrix-os";
import type { SessionState } from "./session";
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

function TabList({ workspaces, selected, disabled, onOpen }: {
  workspaces: Workspace[];
  selected: Tab | null;
  disabled: boolean;
  onOpen(tab: Tab): void;
}) {
  const filled = workspaces.filter(({ tabs }) => tabs.length > 0);
  const selectedKey = selected && keyOf(selected);
  if (filled.length === 0) return <p className="note">{NO_TABS}</p>;
  return (
    <>
      {filled.map((workspace) => (
        <section key={workspace.id} aria-label={workspaceName(workspace)}>
          <h2>{workspaceName(workspace)}</h2>
          <ul>
            {workspace.tabs.map((tab) => (
              <li key={keyOf(tab)}>
                <button type="button" className="row" disabled={disabled} aria-current={keyOf(tab) === selectedKey} onClick={() => { onOpen(tab); }}>
                  <span className="name">{tab.name}</span>
                  <span className="state">{TAB_STATUS_COPY[tab.status]}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function TerminalApp({ os, terminal }: { os: MatrixOs; terminal: MatrixTerminal }) {
  /** Any `conflict` is final for this document: only a reload makes the app work again. */
  const [replaced, setReplaced] = useState(false);
  const onReplaced = useCallback(() => { setReplaced(true); }, []);
  const { workspaces, error, live, attachState, retry } = useTerminals({ os, terminal, replaced, onReplaced });
  /** Kept by value: an open terminal stays on screen after it leaves the list. */
  const [selected, setSelected] = useState<Tab | null>(null);
  const [session, setSession] = useState<SessionState>({ status: "connecting" });
  /** A pending attach cannot be withdrawn, so the owner cannot leave it: it would still take the input. */
  const pending = selected !== null && session.status === "connecting";

  const onSession = useCallback((next: SessionState) => {
    setSession(next);
    if ((next.status === "refused" && next.code === "conflict") || (next.status === "closed" && next.reason === "conflict")) onReplaced();
  }, [onReplaced]);
  function open(tab: Tab): void {
    if (selected && keyOf(selected) === keyOf(tab)) return;
    setSelected(tab);
    setSession({ status: "connecting" });
  }
  function leave(): void {
    setSelected(null);
    // The owner may have answered the approval prompt since the list loaded.
    retry();
  }

  // In place of the list, which is stale, and of the terminal, whose stream ends with it.
  if (replaced) return <Blocked text={ERROR_COPY.conflict} />;
  if (!workspaces) {
    if (error) return <Blocked text={ERROR_COPY[error]} {...(error === "undeclared" || error === "denied" ? {} : { onRetry: retry })} />;
    return <main className="blocked"><p role="status">Loading terminals</p></main>;
  }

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
        <TabList workspaces={workspaces} selected={selected} disabled={pending} onOpen={open} />
      </nav>
      {selected
        ? <TerminalPane key={keyOf(selected)} terminal={terminal} terminalRef={selected.ref} name={selected.name} state={session} onState={onSession} onLeave={leave} />
        : <section className="pane idle"><p>Choose a terminal to open it.</p></section>}
    </main>
  );
}
