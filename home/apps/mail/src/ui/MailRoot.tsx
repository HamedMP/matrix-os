import { AlertCircle, Keyboard, Mail, PenSquare, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AppFrame, Dialog, EmptyState, Spinner, SplitPane, useToast } from "../../../_shared/office-ui";
import { MAIL_KEY_BINDINGS, selectActiveDraft, selectActiveView, type MailAccountEntry, type MailStore, type ThreadKey } from "../model";
import { BulkBar } from "./BulkBar";
import { DraftChips } from "./DraftChips";
import { Composer } from "./compose/Composer";
import { MailUiContext } from "./context";
import { FolderRail } from "./FolderRail";
import { createLayoutStore, DEFAULT_LAYOUT, LAYOUT_LIMITS } from "./layout-prefs";
import { ReadingPane } from "./ReadingPane";
import { SearchBar } from "./SearchBar";
import { ThreadList } from "./ThreadList";
import { UndoBar } from "./UndoBar";
import { useMailAccounts } from "./use-mail-accounts";
import { useMailKeyboard } from "./use-mail-keyboard";
import { useMailState, useMailStore } from "./use-mail-store";

function Inbox({ entries }: { entries: MailAccountEntry[] }) {
  const store = useMailStore(entries);
  return store ? <Workspace store={store} entries={entries} /> : <Spinner label="Opening mail" />;
}

function Workspace({ entries, store }: { entries: MailAccountEntry[]; store: MailStore }) {
  const toast = useToast();
  const state = useMailState(store);
  const dragKeys = useRef<ThreadKey[]>([]);
  const search = useRef<HTMLInputElement>(null);
  const [help, setHelp] = useState(false);
  useMailKeyboard({ store, onEffect: (effect) => { if (effect === "focusSearch") search.current?.focus(); }, onHelp: () => setHelp(true), enabled: !help });
  const [preferences] = useState(() => createLayoutStore(window.MatrixOS));
  const [layout, setLayout] = useState(DEFAULT_LAYOUT);
  useEffect(() => {
    let active = true;
    void preferences.load().then((loaded) => { if (active) setLayout(loaded); });
    return () => { active = false; preferences.dispose(); };
  }, [preferences]);
  const view = selectActiveView(state);
  const checkedAt = view?.status === "ready" && !view.error ? view.loadedAt : null;
  const ownAddresses = entries.map(({ account }) => account.address.toLowerCase());
  const visible = store.visibleThreadKeys();
  const draft = selectActiveDraft(state);
  return (
    <MailUiContext.Provider value={{
      store, entries, bridge: window.MatrixOS, now: Date.now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, ownAddresses, dragKeys,
      notify: (title, tone, action) => { toast.show({ title, tone, action }); },
    }}>
      <AppFrame
        className={state.openThread ? "mail-app has-thread" : "mail-app"}
        title="Mail"
        titleIcon={<Mail size={18} />}
        titleActions={<>
          <button type="button" className="oui-button oui-button--primary" onClick={() => store.compose()}><PenSquare size={15} /> New message</button>
          <button type="button" className="oui-icon-button" aria-label="Refresh" onClick={() => void store.refresh()}><RefreshCw size={15} /></button>
          <button type="button" className="oui-icon-button" aria-label="Keyboard shortcuts" onClick={() => setHelp(true)}><Keyboard size={15} /></button>
        </>}
        toolbar={<SearchBar ref={search} searching={view?.descriptor.kind === "search"} />}
        banner={state.error ? <div className="mail-banner" role="alert">
          <AlertCircle size={15} aria-hidden="true" /><span className="mail-banner__text">{state.error.message}</span>
          <button type="button" className="oui-icon-button" aria-label="Dismiss error" onClick={store.clearError}><X size={15} /></button>
        </div> : undefined}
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
            first={<section className="mail-list-pane" aria-label="Conversation list">
              <BulkBar state={state} visible={visible} /><ThreadList state={state} keys={visible} />
            </section>}
            second={<section className="mail-reading-pane" aria-label="Reading pane"><ReadingPane state={state} /></section>}
          />
        </div>
        <UndoBar undo={state.undo} />
        {draft?.open && <div className="mail-composer-dock" data-mail-keys="off"><Composer key={draft.localId}
          store={store} state={state} draft={draft} entries={entries} onClose={() => store.closeDraft(draft.localId)} /></div>}
        <DraftChips state={state} />
        <Dialog open={help} onClose={() => setHelp(false)} title="Keyboard shortcuts">
          <dl>{MAIL_KEY_BINDINGS.map(({ key, label }) => (
            <div key={key}><dt>{label}</dt><dd><kbd>{key}</kbd></dd></div>
          ))}</dl>
        </Dialog>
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
