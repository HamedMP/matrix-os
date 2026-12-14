"use client";

import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { ArrowLeftRight, ArrowUp, AtSign, BookOpen, FileText, GitBranch, GitPullRequest, PanelsTopLeft, Paperclip,
  ShieldCheck, SquareTerminal, Wrench, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { canonicalComposerSelectionIsRunnable, type CanonicalComposerSelection } from "../../../canonical-composer-selection.js";
import { studioPermissionModeLabel } from "../../../chat/composer/permission-mode-label.js";
import { Button } from "../../../Button.js";
import { Choice, Cut, Flyout, Icon, PickerList, Row, Sheet } from "../ui/index.js";
import { ChatContext, type ChatPlaceNavigation } from "./ChatContext.js";
import { ChatModels, libraryChatSelection } from "./ChatModels.js";
import { projectHost, type DraftPlaces, type LibraryChatDraft } from "./draft.js";
import { sessionHarness } from "./harness.js";
import { PickerSheet } from "./Picker.js";
import { SessionMark } from "./SessionMark.js";
import { UsageButton } from "./Usage.js";
import type { SessionUsage } from "./usage-model.js";
import "./chat.css";

type LibraryChatRuntime = {
  kind: "matrix-node-required";
  onSetup(computerId: string): void;
};

export interface LibraryChatProps {
  draft: LibraryChatDraft;
  places: DraftPlaces;
  /** The trusted Provider V3 catalog for the computer selected by draft.placement.computerId. */
  catalog?: CanonicalProviderCatalog | null;
  /** Runtime setup for this draft’s selected computer. Omit when the host can use canonical Chat. */
  runtime?: LibraryChatRuntime;
  activeSpace?: string | null;
  onChange(draft: LibraryChatDraft): void;
  /** The host's existing Chat admission. Keep the same request identity when retrying an unconfirmed turn. */
  onSend(draft: LibraryChatDraft & { selection: CanonicalComposerSelection }): Promise<{ chatId: string }>;
  /** Commit the accepted chat to the originating tab and apply its Space changes, even if another tab is now active. */
  onStarted(chatId: string, submitted: LibraryChatDraft): void;
  title?: string;
  driver?: string | null;
  usage?: SessionUsage;
  navigate?: ChatPlaceNavigation;
  checkouts?: readonly { id: string; text: string; disabled?: boolean }[];
  checkoutLink?: { label: string; open(): void };
  onOpenTerminal?(): void;
  onAddToSpace?(anchor: HTMLElement): void;
  onChangeComputer?(anchor: HTMLElement): void;
  references?: readonly { id: string; label: string }[];
  /** Continue rendering the existing Matrix Chat conversation and composer after the first turn. */
  conversation?: ReactNode;
}

const suggestions = [
  { icon: Wrench, label: "Fix failing tests" },
  { icon: BookOpen, label: "Explain this repo" },
  { icon: GitPullRequest, label: "Review my last PR" },
];

export function LibraryChat({
  draft, places, catalog, runtime, activeSpace, onChange, onSend, onStarted, title = "New chat", driver, usage,
  navigate, checkouts, checkoutLink, onOpenTerminal, onAddToSpace, onChangeComputer, references = [], conversation,
}: LibraryChatProps) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const mention = useRef<HTMLButtonElement>(null);
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [accepted, setAccepted] = useState<{ draftId: string; chatId: string }>();
  const [flyout, setFlyout] = useState<{ kind: "reference" | "attachment"; anchor: HTMLElement; open: boolean }>();
  const [query, setQuery] = useState("");
  const [paste, setPaste] = useState("");
  const sentChatId = draft.chatId ?? (accepted?.draftId === draft.id ? accepted.chatId : undefined);
  const sent = Boolean(sentChatId);
  const activeCatalog = runtime ? null : catalog;
  const selection = activeCatalog ? libraryChatSelection(activeCatalog, draft.selection) : null;
  const instance = activeCatalog?.instances.find(item => item.id === selection?.instanceId);
  const harnessDriver = driver ?? instance?.driverKind;
  const harness = sessionHarness(harnessDriver).name ?? "Matrix Chat";
  const project = places.projects.find(item => item.id === draft.placement.projectId);
  const computer = places.computers.find(item => item.id === draft.placement.computerId);
  const match = references.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));
  const firstCheckout = checkouts?.[0];
  const targetAvailable = projectHost(places, draft.placement.projectId, draft.placement.computerId) === draft.placement.computerId;
  const canSend = Boolean(targetAvailable && draft.text.trim() && activeCatalog && canonicalComposerSelectionIsRunnable(activeCatalog, selection));
  const setupLocked = pending || sent;
  const planning = selection?.interactionMode === "plan";
  const permission = planning ? "plan" : selection?.permissionMode ?? "supervised";
  const permissions = instance?.supports.permissionModes ?? ["supervised"];
  const permissionOptions = [
    ...permissions.map(id => ({ id, text: id === "plan" ? "Plan only" : studioPermissionModeLabel(id) })),
    ...(instance?.supports.interactionModes.includes("plan") && !permissions.includes("plan") ? [{ id: "plan", text: "Plan only" }] : []),
  ];

  useLayoutEffect(() => {
    if (!sent) textarea.current?.focus({ preventScroll: true });
  }, [draft.id, sent]);

  const fill = (text: string) => {
    onChange({ ...draft, text });
    setFailed(false);
  };
  const changeSelection = (next: CanonicalComposerSelection) => onChange({ ...draft, selection: next });

  async function send() {
    if (setupLocked || sending.current || !canSend || !selection) return;
    sending.current = true;
    setPending(true);
    setFailed(false);
    const submitted = { ...draft, text: draft.text.trim(), selection };
    let chatId: string;
    try {
      ({ chatId } = await onSend(submitted));
      setAccepted({ draftId: draft.id, chatId });
    } catch (error) {
      console.warn("Studio chat could not send", error instanceof Error ? error.name : "UnknownError");
      setFailed(true);
      return;
    } finally {
      sending.current = false;
      setPending(false);
    }
    try {
      onStarted(chatId, submitted);
    } catch (error) {
      console.warn("Studio chat was accepted but could not be opened", error instanceof Error ? error.name : "UnknownError");
      setFailed(true);
    }
  }

  const close = () => setFlyout(previous => previous && { ...previous, open: false });
  return <section className="st-lib-chat ph-no-capture" aria-label={sent ? title : "New chat"}>
    <header>
      <SessionMark driver={harnessDriver} label={harness} />
      <strong><Cut>{title}</Cut></strong>
      <ChatContext draft={sentChatId ? { ...draft, chatId: sentChatId } : draft} places={places} activeSpace={activeSpace} onChange={onChange} navigate={navigate} disabled={pending} />
      <span className="st-lib-chat-spacer" aria-hidden />
      <UsageButton title={title} driver={harnessDriver} harness={harness} hasTurns={sent} usage={usage ?? (sent ? {} : { elapsedMs: 0 })} />
      {onOpenTerminal && <Icon icon={SquareTerminal} label="Open terminal here" action={onOpenTerminal} disabled={pending || Boolean(draft.placement.pendingCheckout)} />}
      {sent && onAddToSpace && <Icon icon={PanelsTopLeft} label="Add chat to Space" onClick={event => onAddToSpace(event.currentTarget)} />}
    </header>
    {sent ? <>
      {failed && <p className="st-lib-chat-error" role="alert">Message sent. Could not open this chat.</p>}
      <div className="st-lib-chat-conversation">{conversation}</div>
      {(checkoutLink || onChangeComputer) && <div className="st-lib-chat-related">
        {checkoutLink && <Row onClick={checkoutLink.open}><GitBranch aria-hidden />{checkoutLink.label}</Row>}
        {onChangeComputer && <Row onClick={event => onChangeComputer(event.currentTarget)}><ArrowLeftRight aria-hidden />Change computer</Row>}
      </div>}
    </> : <div className="st-lib-chat-empty">
      <div className="st-lib-compose-wrap">
        <h1>{project ? `What should we build in ${project.label}?` : "What should we build?"}</h1>
        <form className="st-lib-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
          {draft.attachments.map((_, index) => <Row key={index} className="st-lib-chat-snippet" disabled={pending}
            onClick={() => onChange({ ...draft, attachments: draft.attachments.filter((_, position) => position !== index) })}>
            <FileText aria-hidden />Snippet {index + 1}<X aria-hidden />
          </Row>)}
          <textarea ref={textarea} aria-label="Ask anything" placeholder="Ask anything. @ files, / commands" value={draft.text}
            rows={2} maxLength={12_000} disabled={pending}
            onChange={event => {
              const value = event.target.value;
              fill(value);
              if (value.endsWith("@") && mention.current && references.length) {
                setQuery("");
                setFlyout({ kind: "reference", anchor: mention.current, open: true });
              }
            }}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }} />
          <div className="st-lib-compose-tools">
            <Icon icon={Paperclip} label="Attach text" disabled={pending} onClick={event => setFlyout({ kind: "attachment", anchor: event.currentTarget, open: true })} />
            <Icon ref={mention} icon={AtSign} label="Mention a file" disabled={pending} onClick={event => {
              setQuery("");
              setFlyout({ kind: "reference", anchor: event.currentTarget, open: true });
            }} />
            <span className="st-lib-chat-spacer" aria-hidden />
            <ChatModels catalog={activeCatalog} selection={selection} onChange={changeSelection} disabled={pending || Boolean(runtime)} />
            <Button tone="studio" type="submit" className="st-lib-chat-send" aria-label="Send" disabled={pending || !canSend}>
              <ArrowUp size={16} aria-hidden />
            </Button>
          </div>
        </form>
        <div className="st-lib-chat-settings">
          {firstCheckout && checkouts && <Choice compact label="Working folder" icon={GitBranch} options={checkouts}
            value={draft.placement.checkoutId ?? firstCheckout.id} disabled={pending}
            onChange={checkoutId => onChange({ ...draft, placement: { ...draft.placement, checkoutId } })} />}
          <span className="st-lib-chat-spacer" aria-hidden />
          <Choice compact icon={ShieldCheck} label="Permission" value={permission} options={permissionOptions}
            disabled={pending || !selection} onChange={id => {
              if (!selection || !instance) return;
              if (id === "plan" && !permissions.includes("plan")) changeSelection({ ...selection, interactionMode: id });
              else changeSelection({ ...selection, permissionMode: id,
                interactionMode: planning ? instance.supports.interactionModes.find(mode => mode !== "plan") ?? selection.interactionMode : selection.interactionMode });
            }} />
        </div>
        {runtime?.kind === "matrix-node-required" && <div className="st-lib-chat-runtime-note">
          <span role="status">Chat on {computer?.label ?? "this computer"} needs Matrix Node</span>
          <Button tone="studio" variant="outline" size="sm" onClick={() => runtime.onSetup(draft.placement.computerId)}>
            Set up Matrix Node
          </Button>
        </div>}
        {failed && <p className="st-lib-chat-error" role="alert">Could not send this message. Try again.</p>}
        <div className="st-lib-chat-suggestions">
          {suggestions.map(({ label, icon: Mark }) => <Row key={label} disabled={pending}
            onClick={() => { fill(label); textarea.current?.focus(); }}><Mark aria-hidden />{label}</Row>)}
        </div>
      </div>
    </div>}
    {flyout && <Flyout anchor={flyout.anchor} open={flyout.open} label={flyout.kind === "reference" ? "Mention a file" : "Attach text"} onClose={close}>
      {flyout.kind === "reference"
        ? <PickerSheet title="Reference by name" onClose={close}>
            <PickerList label="Find a file" query={query} onQuery={setQuery} items={match} empty={<p>No matching files.</p>}
              onSelect={id => {
                const reference = match.find(item => item.id === id);
                if (!reference) return;
                const text = draft.text.replace(/@$/, "");
                fill(`${text}${text && !/\s$/.test(text) ? " " : ""}@${reference.label} `);
                close();
                textarea.current?.focus();
              }} />
          </PickerSheet>
        : <Sheet title="Attach text or code" onClose={close} onSubmit={event => {
              event.preventDefault();
              if (!paste.trim() || draft.attachments.length >= 4) return;
              onChange({ ...draft, attachments: [...draft.attachments, paste] });
              setPaste("");
              close();
              textarea.current?.focus();
            }} footer={<Button tone="studio" type="submit" disabled={!paste.trim() || draft.attachments.length >= 4}>Attach</Button>}>
            <textarea aria-label="Text or code" placeholder="Paste a snippet…" maxLength={6_000} rows={5}
              value={paste} onChange={event => setPaste(event.target.value)} />
          </Sheet>}
    </Flyout>}
  </section>;
}
