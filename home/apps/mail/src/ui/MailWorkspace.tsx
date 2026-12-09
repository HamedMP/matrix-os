/**
 * The three-pane Mail workspace: folder rail, conversation list and reading
 * pane in resizable panes, with search, bulk actions, keyboard commands, the
 * undo toast and the composer and agent slots.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AlertCircle, Keyboard, Mail, PenLine, Rabbit, RefreshCw, X } from "lucide-react";
import { AppFrame, SplitPane, askContextLabel, openIntegrationsSettings, useToast, type ConnectBridge } from "../../../_shared/office-ui";
import type { MailAi } from "../agent/ai";
import {
  selectActiveDraft,
  selectActiveView,
  selectInboxUnread,
  selectVisibleThreadKeys,
  type MailAccountEntry,
  type MailCommandEffect,
  type MailStore,
  type ThreadKey,
} from "../model";
import { BulkBar } from "./BulkBar";
import { hostBridge, MailUiContext, type MailBridge, type MailUi } from "./context";
import { DraftChips } from "./DraftChips";
import { FolderRail } from "./FolderRail";
import type { DraftProposal } from "../agent/proposals";
import { useExternal } from "./agent/use-external";
import { AccountSwitcher } from "./home/AccountSwitcher";
import { MobileHeader } from "./MobileHeader";
import { useCompact } from "./use-compact";
import { MailHome } from "./home/MailHome";
import { createLayoutStore, DEFAULT_LAYOUT, LAYOUT_LIMITS, type MailLayout } from "./layout-prefs";
import { ReadingPane } from "./ReadingPane";
import { SearchBar } from "./SearchBar";
import { ShortcutHelp } from "./ShortcutHelp";
import { ComposerSlot, MailAgentPanelSlot } from "./slots";
import { ThreadList } from "./ThreadList";
import { UndoBar } from "./UndoBar";
import { useMailAgent } from "./use-mail-agent";
import { useMailKeyboard } from "./use-mail-keyboard";
import { useMailState } from "./use-mail-store";

export interface MailWorkspaceProps {
  store: MailStore;
  entries: readonly MailAccountEntry[];
  /** Defaults to `window.MatrixOS`. */
  bridge?: MailBridge;
  now?: () => number;
  timeZone?: string;
  /** Defaults to `MatrixOS.ai`; null turns the mail agent off. */
  ai?: MailAi | null;
  /** Outlook mailboxes waiting for direct Graph, shown as "coming soon" in the rail (MAIL-8). */
  comingSoon?: readonly string[];
}

function runtimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch (error: unknown) {
    if (error instanceof RangeError) return "UTC";
    throw error;
  }
}

const defaultNow = () => Date.now();
const NO_PROPOSALS: readonly DraftProposal[] = [];
const NO_SOON: readonly string[] = [];

export function MailWorkspace({ store, entries, bridge = hostBridge(), now = defaultNow, timeZone, ai, comingSoon = NO_SOON }: MailWorkspaceProps) {
  const state = useMailState(store);
  const agent = useMailAgent(store, entries, ai);
  const toast = useToast();
  const searchRef = useRef<HTMLInputElement>(null);
  const agentToggleRef = useRef<HTMLButtonElement>(null);
  const dragKeys = useRef<ThreadKey[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  // The Mail home (H.3) is the first rail entry; any list in the rail leaves it.
  const [homeOpen, setHomeOpen] = useState(false);
  const [askContext, setAskContext] = useState<string | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  // The mailbox the home and its nav show (H.3 account switcher).
  const [homeAccountId, setHomeAccountId] = useState<string | undefined>(undefined);
  // Phone width (M10.4): one column, a large title, review pills on rows with an agent draft.
  const compact = useCompact();
  const [mobileSearch, setMobileSearch] = useState(false);
  const proposals = useExternal(agent?.context.proposals, (registry) => (registry as { list(): readonly DraftProposal[] }).list(), NO_PROPOSALS);
  const waiting = useMemo(() => proposals.filter((proposal) => proposal.status === "proposed"), [proposals]);
  const review = useMemo(() => new Set(waiting.flatMap((proposal) => (proposal.threadKey ? [proposal.threadKey as ThreadKey] : []))), [waiting]);
  const [layout, setLayout] = useState<MailLayout>(DEFAULT_LAYOUT);
  const [layoutStore] = useState(() => createLayoutStore(bridge));
  const zone = useMemo(() => timeZone ?? runtimeZone(), [timeZone]);

  useEffect(() => {
    let live = true;
    void layoutStore.load().then((loaded) => {
      if (live) setLayout(loaded);
    });
    return () => {
      live = false;
      layoutStore.dispose();
    };
  }, [layoutStore]);

  const resize = (patch: Partial<MailLayout>) => {
    const next = { ...layout, ...patch };
    setLayout(next);
    layoutStore.save(next);
  };

  const ui = useMemo<MailUi>(() => ({
    store,
    entries,
    bridge,
    now,
    timeZone: zone,
    ownAddresses: entries.map((entry) => entry.account.address.toLowerCase()),
    dragKeys,
    leaveHome: () => setHomeOpen(false),
    askAbout: (label: string) => {
      setAskContext(label);
      setAgentOpen(true);
    },
    agentOpen,
    notify: (title, tone = "info", action) => {
      toast.show({ title, tone, action });
    },
  }), [store, entries, bridge, now, zone, toast, agentOpen]);

  // Cmd/Ctrl+J (M.3): pin the open conversation in the Assistant, or just open it.
  const askAboutOpen = () => {
    const open = store.getSnapshot().openThread?.thread;
    if (open) ui.askAbout?.(askContextLabel({ kind: "message", text: open.subject.trim() || "(no subject)", anchor: { label: "", ref: "" } }));
    else setAgentOpen(true);
  };

  const closeAgent = () => {
    setAgentOpen(false);
    agentToggleRef.current?.focus();
  };
  // Escape inside the panel closes it, unless a dialog opened from the panel took the key.
  const onAgentKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const target = event.target as Element;
    if (target.closest('[role="dialog"], [role="alertdialog"]')) return;
    event.preventDefault();
    closeAgent();
  };

  const onEffect = (effect: MailCommandEffect) => {
    if (effect === "focusSearch") searchRef.current?.focus();
  };
  useMailKeyboard({ store, onEffect, onHelp: () => setHelpOpen(true), onAsk: askAboutOpen, enabled: !helpOpen });

  const visible = selectVisibleThreadKeys(state, now(), zone);
  const view = selectActiveView(state);
  const draft = selectActiveDraft(state);
  const composing = draft !== null && draft.open;

  const banner = state.error ? (
    <div className="mail-banner" role="alert">
      <AlertCircle size={15} aria-hidden="true" />
      <span className="mail-banner__text">{state.error.message}</span>
      {state.error.retryable && (
        <button type="button" className="oui-button oui-button--ghost" onClick={() => { store.clearError(); void store.refresh(); }}>Try again</button>
      )}
      <button type="button" className="oui-icon-button" aria-label="Dismiss" onClick={() => store.clearError()}><X size={14} /></button>
    </div>
  ) : undefined;

  // One mailbox drives the home: its conversations, its saved draft, Open all and New message.
  const homeAccount = homeAccountId ?? entries[0]?.account.id;
  const scopeHome = entries.length > 1 && homeAccount !== undefined;
  const openHomeInbox = () => {
    setHomeOpen(false);
    const inbox = scopeHome ? state.folders[homeAccount]?.find((folder) => folder.role === "inbox") : undefined;
    void store.openView(inbox ? { kind: "folder", accountId: homeAccount, folderId: inbox.id } : { kind: "unified", role: "inbox" });
  };
  const newMessage = (
    <button type="button" className="oui-button oui-button--primary" onClick={() => store.compose(homeOpen && scopeHome ? homeAccount : undefined)}>
      <PenLine size={12} aria-hidden="true" /> New message
    </button>
  );
  // H.3 header: the mailbox switcher and New message. M.1 header: New message, Refresh, Assistant, shortcuts.
  const titleActions = homeOpen ? (
    <>
      <AccountSwitcher
        accounts={entries.map((entry) => entry.account)}
        activeId={homeAccount ?? ""}
        unread={selectInboxUnread(state)}
        comingSoon={comingSoon}
        onSelect={setHomeAccountId}
        onAddAccount={() => void openIntegrationsSettings((window as unknown as { MatrixOS?: ConnectBridge }).MatrixOS, "gmail")}
      />
      {newMessage}
    </>
  ) : (
    <>
      {newMessage}
      <button type="button" className="oui-icon-button" aria-label="Refresh" title="Refresh" onClick={() => void store.refresh()}>
        <RefreshCw size={16} className={view?.status === "loading" ? "mail-spin" : undefined} />
      </button>
      <button
        ref={agentToggleRef}
        type="button"
        className="oui-icon-button"
        aria-label="Assistant"
        aria-pressed={agentOpen}
        title="Assistant (⌘J)"
        onClick={() => setAgentOpen((open) => !open)}
      >
        <Rabbit size={16} />
      </button>
      <button type="button" className="oui-icon-button" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" onClick={() => setHelpOpen(true)}>
        <Keyboard size={16} />
      </button>
    </>
  );

  const statusText = view?.status === "loading"
    ? (view.fromCache ? "Showing saved mail, checking for new mail…" : "Loading…")
    : view?.loadedAt ? "Up to date" : view?.fromCache ? "Showing saved mail" : "";

  return (
    <MailUiContext.Provider value={ui}>
      <AppFrame
        className={["mail-app", state.openThread && "has-thread", homeOpen && "is-home", compact && "is-compact", compact && mobileSearch && "is-searching"].filter(Boolean).join(" ")}
        title="Mail"
        titleIcon={<Mail size={16} />}
        titleActions={titleActions}
        toolbar={homeOpen ? undefined : <SearchBar ref={searchRef} searching={view?.descriptor.kind === "search"} />}
        banner={banner}
        rightPanel={agentOpen ? (
          <div className="mail-agent-dock" data-mail-keys="off" onKeyDown={onAgentKeyDown}>
            <MailAgentPanelSlot agent={agent} store={store} state={state} entries={entries} onClose={closeAgent} askContext={askContext} onClearAskContext={() => setAskContext(null)} />
          </div>
        ) : undefined}
        rightPanelLabel="Assistant"
        statusBar={homeOpen ? undefined : <span className="mail-status" aria-live="polite">{statusText}</span>}
      >
        <SplitPane
          className="mail-split"
          label="Resize folder list"
          size={layout.rail}
          minSize={LAYOUT_LIMITS.rail.min}
          maxSize={LAYOUT_LIMITS.rail.max}
          onSizeChange={(rail) => resize({ rail })}
          first={<FolderRail state={state} homeActive={homeOpen} onHome={() => setHomeOpen(true)} comingSoon={comingSoon} homeAccountId={homeAccountId} />}
          second={homeOpen ? (
            <section className="mail-home-pane" aria-label="Mail home">
              <MailHome
                state={state} store={store} ownAddresses={ui.ownAddresses} now={now()} onOpenInbox={() => setHomeOpen(false)} onOpenAll={openHomeInbox}
                {...(scopeHome ? { accountId: homeAccount } : {})}
                {...(agent ? { onAskRabbit: (text: string) => { setAgentOpen(true); void agent.ask(text); } } : {})}
              />
            </section>
          ) : (
            <SplitPane
              className="mail-split mail-split--content"
              label="Resize conversation list"
              size={layout.list}
              minSize={LAYOUT_LIMITS.list.min}
              maxSize={LAYOUT_LIMITS.list.max}
              onSizeChange={(list) => resize({ list })}
              first={(
                <section className="mail-list-pane" aria-label="Conversation list">
                  {compact && (
                    <MobileHeader
                      address={entries[0]?.account.address}
                      waiting={waiting.length}
                      searching={mobileSearch}
                      onSearch={() => {
                        setMobileSearch((on) => !on);
                        requestAnimationFrame(() => searchRef.current?.focus());
                      }}
                      onCompose={() => store.compose()}
                    />
                  )}
                  {!compact && <BulkBar state={state} visible={visible} />}
                  <ThreadList state={state} keys={visible} compact={compact} review={review} />
                </section>
              )}
              second={<section className="mail-reading-pane" aria-label="Reading pane"><ReadingPane state={state} /></section>}
            />
          )}
        />
        {composing && (
          <div className="mail-composer-dock" data-mail-keys="off">
            <ComposerSlot
              key={draft.localId}
              store={store}
              state={state}
              draft={draft}
              entries={entries}
              proposals={agent?.context.proposals}
              onClose={() => store.closeDraft(draft.localId)}
            />
          </div>
        )}
        <DraftChips state={state} />
        <UndoBar undo={state.undo} />
        <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
      </AppFrame>
    </MailUiContext.Provider>
  );
}
