import { AlertCircle, Keyboard, Mail, PenSquare, Plug, RefreshCw, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppFrame, EmptyHome, EmptyState, ShortcutSheet, Spinner, SplitPane, connectAppsHint, openIntegrationsSettings, useToast } from "../../../_shared/office-ui";
import { MAIL_KEY_BINDINGS, UNIFIED_INBOX, selectActiveDraft, selectActiveView, type MailAccountEntry, type MailStore, type ThreadKey } from "../model";
import { BulkBar } from "./BulkBar";
import { DraftChips } from "./DraftChips";
import { Composer } from "./compose/Composer";
import { MailUiContext, type MailUi } from "./context";
import { FolderRail } from "./FolderRail";
import { MailHome } from "./home/MailHome";
import { createLayoutStore, DEFAULT_LAYOUT, LAYOUT_LIMITS } from "./layout-prefs";
import { ReadingPane } from "./ReadingPane";
import { SearchBar } from "./SearchBar";
import { SyncStatus } from "./SyncStatus";
import { ThreadList } from "./ThreadList";
import { UndoBar } from "./UndoBar";
import { useMailAccounts } from "./use-mail-accounts";
import { useMailKeyboard } from "./use-mail-keyboard";
import { useMailState, useMailStore } from "./use-mail-store";

function Inbox({ entries, comingSoon }: { entries: MailAccountEntry[]; comingSoon?: string[] }) {
  const store = useMailStore(entries);
  return store ? <Workspace store={store} entries={entries} comingSoon={comingSoon} /> : <Spinner label="Opening mail" />;
}

const shortcutRows = MAIL_KEY_BINDINGS.map(({ label, key }) => ({ label, keys: [[key]] }));

function Workspace({ entries, store, comingSoon }: { entries: MailAccountEntry[]; store: MailStore; comingSoon?: string[] }) {
  const toast = useToast();
  const state = useMailState(store);
  const dragKeys = useRef<ThreadKey[]>([]);
  const search = useRef<HTMLInputElement>(null);
  const [help, setHelp] = useState(false);
  const [home, setHome] = useState(false);
  useMailKeyboard({ store, onEffect: (effect) => { if (effect === "focusSearch") search.current?.focus(); }, onHelp: () => setHelp(true), enabled: !help });
  const [preferences] = useState(() => createLayoutStore(window.MatrixOS));
  const [layout, setLayout] = useState(DEFAULT_LAYOUT);
  useEffect(() => {
    let active = true;
    void preferences.load().then((loaded) => { if (active) setLayout(loaded); });
    return () => { active = false; preferences.dispose(); };
  }, [preferences]);
  const view = selectActiveView(state);
  const ui = useMemo<MailUi>(() => ({
    store, entries, bridge: window.MatrixOS, now: Date.now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ownAddresses: entries.map(({ account }) => account.address.toLowerCase()), dragKeys,
    leaveHome: () => setHome(false),
    notify: (title, tone, action) => { toast.show({ title, tone, action }); },
  }), [store, entries, toast]);
  const visible = store.visibleThreadKeys();
  const draft = selectActiveDraft(state);
  return (
    <MailUiContext.Provider value={ui}>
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
        statusBar={<SyncStatus key={`${view?.key ?? ""}:${view?.status ?? ""}`} view={view} />}
      >
        <div className="mail-split mail-inbox">
          <FolderRail state={state} homeActive={home} onHome={() => setHome(true)} comingSoon={comingSoon} />
          {home ? <section className="mail-home-pane" aria-label="Mail home">
            <MailHome state={state} store={store} ownAddresses={ui.ownAddresses} now={Date.now()} comingSoon={comingSoon}
              onOpenInbox={() => { setHome(false); void store.openView(UNIFIED_INBOX); }} />
          </section> : <SplitPane className="mail-split--content" label="Resize conversation list" size={layout.list}
            minSize={LAYOUT_LIMITS.list.min} maxSize={LAYOUT_LIMITS.list.max}
            onSizeChange={(list) => { const next = { ...layout, list }; setLayout(next); preferences.save(next); }}
            first={<section className="mail-list-pane" aria-label="Conversation list">
              <BulkBar state={state} visible={visible} /><ThreadList state={state} keys={visible} />
            </section>}
            second={<section className="mail-reading-pane" aria-label="Reading pane"><ReadingPane state={state} /></section>}
          />}
        </div>
        <UndoBar undo={state.undo} />
        {draft?.open && <div className="mail-composer-dock" data-mail-keys="off"><Composer key={draft.localId}
          store={store} state={state} draft={draft} entries={entries} onClose={() => store.closeDraft(draft.localId)} /></div>}
        <DraftChips state={state} />
        <ShortcutSheet open={help} onClose={() => setHelp(false)} rows={shortcutRows} />
      </AppFrame>
    </MailUiContext.Provider>
  );
}

export function MailRoot() {
  const { status, reload } = useMailAccounts();
  if (status.kind === "ready") return <Inbox entries={status.entries} comingSoon={status.comingSoon} />;
  if (status.kind === "empty") return (
    <AppFrame className="mail-app" title="Mail" titleIcon={<Mail size={18} />}>
      <div className="mail-onboarding">
        <EmptyHome icon={<Mail />} headline="Connect your mail" description="Connect Gmail to read and reply in Matrix OS."
          primary={{ label: "Connect an account", icon: <Plug size={14} />, onClick: () => { openIntegrationsSettings(window.MatrixOS, "gmail"); } }}
          secondary={{ label: "I have connected an account", onClick: reload }} hint={connectAppsHint("Gmail")} />
      </div>
    </AppFrame>
  );
  const headline = status.kind === "outlook_soon" ? "Outlook mail is coming soon" : "Mail accounts are unavailable";
  return (
    <AppFrame className="mail-app" title="Mail" titleIcon={<Mail size={18} />}>
      {status.kind === "loading" ? <Spinner label="Finding your mail accounts" /> : <EmptyState
        icon={<Mail />}
        headline={headline}
        description={status.kind === "outlook_soon" ? status.labels.join(", ") : undefined}
        action={{ label: "Check again", onClick: reload }}
      />}
    </AppFrame>
  );
}
