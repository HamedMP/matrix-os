import { Mail, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { AppFrame, EmptyState, Spinner, SplitPane, useToast } from "../../../_shared/office-ui";
import { selectActiveView, type MailAccountEntry } from "../model";
import { MailUiContext } from "./context";
import { FolderRail } from "./FolderRail";
import { createLayoutStore, DEFAULT_LAYOUT, LAYOUT_LIMITS } from "./layout-prefs";
import { ReadingPane } from "./ReadingPane";
import { ThreadList } from "./ThreadList";
import { useMailAccounts } from "./use-mail-accounts";
import { useMailState, useMailStore } from "./use-mail-store";

function Inbox({ entries }: { entries: MailAccountEntry[] }) {
  const store = useMailStore(entries);
  const toast = useToast();
  const state = useMailState(store);
  const [preferences] = useState(() => createLayoutStore(window.MatrixOS));
  const [layout, setLayout] = useState(DEFAULT_LAYOUT);
  useEffect(() => {
    let active = true;
    void preferences.load().then((loaded) => { if (active) setLayout(loaded); });
    return () => { active = false; preferences.dispose(); };
  }, [preferences]);
  if (!store || !state) return <Spinner label="Opening mail" />;
  const view = selectActiveView(state);
  const checkedAt = view?.status === "ready" && !view.error ? view.loadedAt : null;
  const ownAddresses = entries.map(({ account }) => account.address.toLowerCase());
  return (
    <MailUiContext.Provider value={{
      store, entries, bridge: window.MatrixOS, now: Date.now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, ownAddresses,
      notify: (title, tone, action) => { toast.show({ title, tone, action }); },
    }}>
      <AppFrame
        className={state.openThread ? "mail-app has-thread" : "mail-app"}
        title="Mail"
        titleIcon={<Mail size={18} />}
        titleActions={<button type="button" className="oui-icon-button" aria-label="Refresh" onClick={() => void store.refresh()}><RefreshCw size={15} /></button>}
        toolbar={<div className="mail-search"><span>Unread</span><span>Flagged</span><span>Has attachment</span></div>}
        statusBar={<span className="mail-status" aria-live="polite">
          {checkedAt != null ? <>Up to date <time dateTime={new Date(checkedAt).toISOString()}>{new Date(checkedAt).toLocaleTimeString()}</time></>
            : view?.status === "error" || view?.error ? "Couldn't refresh" : "Checking mail…"}
        </span>}
      >
        <div className="mail-split mail-inbox">
          <FolderRail state={state} />
          <SplitPane className="mail-split--content" label="Resize conversation list" size={layout.list}
            minSize={LAYOUT_LIMITS.list.min} maxSize={LAYOUT_LIMITS.list.max}
            onSizeChange={(list) => { const next = { ...layout, list }; setLayout(next); preferences.save(next); }}
            first={<section className="mail-list-pane" aria-label="Conversation list"><ThreadList state={state} keys={store.visibleThreadKeys()} /></section>}
            second={<section className="mail-reading-pane" aria-label="Reading pane"><ReadingPane state={state} /></section>}
          />
        </div>
      </AppFrame>
    </MailUiContext.Provider>
  );
}

export function MailRoot() {
  const { status, reload } = useMailAccounts();
  if (status.kind === "ready") return <Inbox entries={status.entries} />;
  const headline = status.kind === "empty" ? "Connect your mail" : status.kind === "outlook_soon" ? "Outlook mail is coming soon" : "Mail accounts are unavailable";
  return (
    <AppFrame className="mail-app" title="Mail" titleIcon={<Mail size={18} />}>
      {status.kind === "loading" ? <Spinner label="Finding your mail accounts" /> : <EmptyState
        icon={<Mail />}
        headline={headline}
        description={status.kind === "empty" ? "Open Settings › Connect Apps and connect Gmail." : undefined}
        action={{ label: "Check again", onClick: reload }}
      />}
    </AppFrame>
  );
}
