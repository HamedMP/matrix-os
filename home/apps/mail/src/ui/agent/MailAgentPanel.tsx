/**
 * The Mail agent side panel: quick actions for the open thread and the
 * selection, a free-text prompt, and reviewable results. Put it in
 * `AppFrame`'s `rightPanel`.
 *
 *   <MailAgentPanel agent={agent} store={store} onClose={hide} onShowComposer={show} />
 *
 * Drafts open in the composer as proposals; triage suggestions apply only on
 * the owner's click; bulk drafts send only through ConfirmSend.
 */
import { useMemo, useState, type ReactNode } from "react";
import { Info, Layers, ListChecks, ListTree, PenLine, Rabbit, X } from "lucide-react";
import { AgentPanel, type AgentResult, AskContextChip } from "../../../../_shared/office-ui";
import type { MailAgent, MailAgentState, PanelItem } from "../../agent/controller";
import type { DraftProposal } from "../../agent/proposals";
import type { MailState, MailStore } from "../../model";
import { BulkDraftsDialog } from "./BulkDraftsDialog";
import { DraftBody, SearchBody, SummaryBody, TriageBody } from "./ResultBodies";
import { useExternal } from "./use-external";
import "./mail-agent.css";

export interface MailAgentPanelProps {
  /** Null when the host has no AI; the panel then explains that. */
  agent: MailAgent | null;
  store: MailStore;
  onClose?: () => void;
  /** Called after a draft opens so the app can show the composer. */
  onShowComposer?: () => void;
  /** Rows handed in from a sheet range; opens the bulk dialog with them. */
  bulkRows?: readonly (readonly unknown[])[] | null;
  onBulkRowsConsumed?: () => void;
  /** The conversation pinned by "Ask about this" (spec 2788 MAIL-6). */
  askContext?: string | null;
  onClearAskContext?: () => void;
}

const SAFETY_NOTE = "Drafts the assistant writes open in the composer for your review. Nothing is sent without your click.";
const EMPTY_STATE: MailAgentState = { busy: false, task: null, messages: [], status: [], items: [], error: null };
const NO_PROPOSALS: readonly DraftProposal[] = [];

function resultFor(
  item: PanelItem,
  proposals: readonly DraftProposal[],
  agent: MailAgent,
  onShowComposer: (() => void) | undefined,
): AgentResult | null {
  switch (item.kind) {
    case "draft": {
      const proposal = proposals.find((p) => p.id === item.proposalId);
      if (!proposal) return null;
      return {
        id: item.id,
        title: `${proposal.kind === "reply" ? "Reply draft" : "New draft"}: ${proposal.subject || "(no subject)"}`,
        meta: proposal.to.length ? `To ${proposal.to.join(", ")}` : "No recipients yet",
        status: proposal.status,
        body: (
          <DraftBody
            proposal={proposal}
            onKeep={() => {
              agent.keepDraft(proposal.id);
              onShowComposer?.();
            }}
            onDiscard={() => void agent.discardDraft(proposal.id)}
          />
        ),
      };
    }
    case "summary":
      return { id: item.id, title: `Summary: ${item.digest.subject || "(no subject)"}`, meta: `${item.digest.messageCount} messages`, status: "proposed", body: <SummaryBody digest={item.digest} /> };
    case "search":
      return {
        id: item.id,
        title: `Search: ${item.question}`,
        meta: `${item.result.results.length} found with ${item.result.queries.length} queries`,
        status: "proposed",
        body: <SearchBody result={item.result} onOpen={(hit) => void agent.openResult(hit)} />,
      };
    case "triage":
      return {
        id: item.id,
        title: "Triage suggestions",
        meta: `${item.suggestions.length} ${item.suggestions.length === 1 ? "conversation" : "conversations"}`,
        status: item.status === "applied" ? "accepted" : item.status === "dismissed" ? "rejected" : "proposed",
        body: (
          <TriageBody
            suggestions={item.suggestions}
            status={item.status}
            outcome={item.outcome}
            onToggle={(id, selected) => agent.toggleTriage(item.id, id, selected)}
            onApply={() => void agent.applyTriage(item.id)}
            onDismiss={() => agent.dismissTriage(item.id)}
          />
        ),
      };
  }
}

export function MailAgentPanel({ agent, store, onClose, onShowComposer, bulkRows, onBulkRowsConsumed, askContext = null, onClearAskContext }: MailAgentPanelProps) {
  const state = useExternal(agent, (a) => (a as MailAgent).getState(), EMPTY_STATE);
  const proposals = useExternal(agent?.context.proposals, (p) => (p as { list(): readonly DraftProposal[] }).list(), NO_PROPOSALS);
  const mail = useExternal(store, (s) => (s as MailStore).getSnapshot(), store.getSnapshot()) as MailState;
  const [bulkOpen, setBulkOpen] = useState(false);
  const hasThread = Boolean(mail.openThread);
  const selected = mail.selection.keys.length;
  const showBulk = bulkOpen || Boolean(bulkRows?.length);

  const results = useMemo(
    () => (agent ? state.items.map((item) => resultFor(item, proposals, agent, onShowComposer)).filter((r): r is AgentResult => r !== null) : []),
    [agent, state.items, proposals, onShowComposer],
  );

  // M.3 header: the rabbit, "Assistant", Close. The shared panel's own header stays for its accessible name only.
  const header = (
    <header className="mail-agent__header">
      <Rabbit size={16} aria-hidden="true" />
      <span className="mail-agent__title">Assistant</span>
      <span className="mail-agent__info" role="img" aria-label={SAFETY_NOTE} title={SAFETY_NOTE}><Info size={12} aria-hidden="true" /></span>
      {onClose && <button type="button" className="oui-icon-button" aria-label="Close Assistant" title="Close (Esc)" onClick={onClose}><X size={14} /></button>}
    </header>
  );

  if (!agent) {
    return (
      <div className="mail-agent">
        {header}
        <AgentPanel
          className="mail-agent__panel"
          title="Assistant"
          onSubmit={() => undefined}
          disabled
          emptyHint={<p>The assistant is not available here. Mail still works as usual.</p>}
        />
      </div>
    );
  }

  const afterDraft = (run: Promise<void>) => {
    void run.then(() => {
      if (agent.getState().items[0]?.kind === "draft" && !agent.getState().error) onShowComposer?.();
    });
  };

  const action = (label: string, icon: ReactNode, disabled: boolean, onClick: () => void) => (
    <button type="button" className="oui-button mail-agent__action" disabled={disabled} onClick={onClick}>{icon} {label}</button>
  );
  const quick = (
    <div className="mail-agent__quick" role="group" aria-label="Quick actions">
      {action("Draft a reply", <PenLine size={12} aria-hidden="true" />, !hasThread || state.busy, () => afterDraft(agent.draftReply()))}
      {action("Summarize the thread", <ListTree size={12} aria-hidden="true" />, !hasThread || state.busy, () => void agent.summarize())}
      {action(selected > 1 ? `Suggest triage (${selected})` : "Suggest triage", <ListChecks size={12} aria-hidden="true" />, (!selected && !hasThread) || state.busy, () => void agent.suggestTriage())}
      {action("Bulk drafts…", <Layers size={12} aria-hidden="true" />, state.busy, () => setBulkOpen(true))}
    </div>
  );

  return (
    <div className={askContext ? "mail-agent has-agent has-context" : "mail-agent has-agent"}>
      {header}
      {quick}
      {state.error && (
        <div className="mail-agent__error" role="alert">
          <span>{state.error}</span>
          <button type="button" className="oui-button oui-button--ghost" onClick={agent.clearError}>Dismiss</button>
        </div>
      )}
      {askContext && (
        <div className="mail-agent__context">
          <AskContextChip label={askContext} onRemove={() => onClearAskContext?.()} />
        </div>
      )}
      <AgentPanel
        className="mail-agent__panel"
        title="Assistant"
        messages={state.messages}
        statusLines={state.status}
        results={results}
        busy={state.busy}
        onCancel={agent.cancel}
        onSubmit={(text) => afterDraft(agent.ask(text))}
        placeholder={hasThread ? "Ask about this email…" : "Find a conversation or describe a new email…"}
        suggestions={askContext && hasThread
          ? ["Summarize this thread", "What do they need from me?", "Draft a reply"]
          : hasThread
          ? ["Reply yes and ask for the agenda", "Summarize this thread"]
          : ["Find the document they pushed back on last month", "Write to a contact asking for a call next week"]}
        emptyHint={<p>Drafts the assistant writes open in the composer for your review. Nothing is sent without your click.</p>}
      />
      {showBulk && (
        <BulkDraftsDialog
          open
          agent={agent}
          store={store}
          initialRows={bulkRows ?? null}
          onClose={() => {
            setBulkOpen(false);
            onBulkRowsConsumed?.();
          }}
        />
      )}
    </div>
  );
}
