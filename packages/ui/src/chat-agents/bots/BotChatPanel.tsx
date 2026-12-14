import type { BotAuthorityView, BotInteraction, BotTaskSummary, CanonicalProviderCatalog, CanonicalChatModelSelection, ChatAgent } from "@matrix-os/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { useBotDetailsHost } from "./use-bot-details-host.js";
import type { ChatAgentClient } from "../client.js";
import { AgentAvatar } from "../AgentAvatar.js";
import { chatAgentButtonClass, chatAgentMutedStyle } from "../theme.js";
import { RoutineMessageContext } from "./RoutineMessage.js";
import { useRoutineMessages } from "./use-routine-messages.js";
import { BotEditDialog } from "./BotEditDialog.js";
import { useSavedBotProposal } from "./BotSettingsProposal.js";
import { savedBotProposals } from "./bot-setup-review.js";
import { BotDetailsPanel } from "./BotDetailsPanel.js";
import { BotUnassignedMessageBody } from "./BotMessageBody.js";
import { BotMessageStateContext } from "./bot-message-state.js";
import { useBotConnectionRequest, type ConnectionRequestNavigation, type SubscribeToConnectionChanges } from "./BotConnectionRequest.js";
import { useBotModelRecovery } from "./BotModelRecovery.js";

import { useChatAgentsNavigation } from "../ChatAgentsNavigation.js";

import { useDirectBotChat } from "./use-direct-bot-chat.js";

const REFRESH_INTERVAL_MS = 15_000;

interface BotChatPanelProps {
  children?: ReactNode;
  settingsRunId?: string;
  connectionRunId?: string;
  onOpenResourceSettings?: ConnectionRequestNavigation;
  subscribeToConnectionChanges?: SubscribeToConnectionChanges;
  onSetup?: () => void; onRefreshCatalog?: () => void; onModelChanged?: () => void;
  chatId?: string;
  client?: ChatAgentClient;
  refreshKey?: number;
  directBotId?: string | null;
  catalog?: CanonicalProviderCatalog | null;
  catalogLoading?: boolean;
  visible?: boolean;
  detailsContainer?: HTMLElement | null;
  headerContainer?: HTMLElement | null;
  headerLeading?: ReactNode;
  headerActions?: ReactNode;
}

/** Shared by Web Canvas and Web Desktop through ChatApp. */
export function BotChatPanel({ settingsRunId, connectionRunId, onOpenResourceSettings, subscribeToConnectionChanges, children, chatId, client, refreshKey, directBotId, catalog, catalogLoading = false, visible = true, detailsContainer, headerContainer, headerLeading, headerActions, onSetup, onRefreshCatalog, onModelChanged }: BotChatPanelProps) {
  const navigation = useChatAgentsNavigation();
  const shown = visible && navigation?.opened?.client !== client;
  const bots = client?.bots;
  const agentId = useDirectBotChat(chatId, client, directBotId);
  const settings = useSavedBotProposal(client, chatId, agentId, shown ? settingsRunId : undefined);
  const connection = useBotConnectionRequest(client, chatId, agentId, shown && onOpenResourceSettings ? connectionRunId : undefined);
  const routineMessages = useRoutineMessages(bots?.routines, chatId, Boolean(shown && agentId));
  const [agent, setAgent] = useState<ChatAgent | null>(null);
  const [modelPending, setModelPending] = useState(false);
  const selectionSequence = useRef(0);
  const latestRevision = useRef(-1);
  const [showEdit, setShowEdit] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [interactions, setInteractions] = useState<BotInteraction[]>([]);
  const [interactionsFresh, setInteractionsFresh] = useState(false);
  const [tasks, setTasks] = useState<BotTaskSummary[]>([]);
  const [authority, setAuthority] = useState<BotAuthorityView | null>(null);
  const [showAuthority, setShowAuthority] = useState(false);
  useBotDetailsHost(detailsContainer, shown && showAuthority);
  useEffect(() => {
    if (!shown) { setShowAuthority(false); setShowEdit(false); }
  }, [shown, showAuthority, showEdit]);
  const recovery = useBotModelRecovery();
  const request = recovery?.detailsRequest;
  useEffect(() => { if (request?.agentId === agentId && request.client === client) setShowAuthority(true); }, [request, agentId, client]);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    selectionSequence.current += 1;
    latestRevision.current = -1;
    setAgent(null);
    setModelPending(false);
    setShowEdit(false);
    setInteractions([]);
    setInteractionsFresh(false);
    setTasks([]);
    setAuthority(null);
    setName(null);
    setShowAuthority(false);
    setError("");
    return () => { selectionSequence.current += 1; };
  }, [chatId, bots, agentId]);
  const railDetailsRequest = navigation?.detailsRequest;
  const consumeRailDetails = navigation?.consumeDetails;
  useEffect(() => {
    if (!shown || !agentId || !chatId || railDetailsRequest?.agentId !== agentId || railDetailsRequest.client !== client || railDetailsRequest.chatId !== chatId) return;
    setShowAuthority(true);
    consumeRailDetails?.(railDetailsRequest.sequence);
  }, [shown, agentId, chatId, client, railDetailsRequest, consumeRailDetails]);
  useEffect(() => {
    if (!shown || !agentId || !chatId || !bots || !client) return;
    let current = true;
    const refresh = async () => {
      try {
        const library = await client.list();
        if (!current) return;
        const saved = library.enabled ? library.agents.find(candidate => candidate.id === agentId && !candidate.archived) : undefined;
        if (!saved) throw new Error("Bot definition unavailable");
        if (saved.revision >= latestRevision.current) {
          latestRevision.current = saved.revision; setAgent(saved); setName(saved.name);
        }
        if (!saved.recipeRef) {
          setInteractions([]); setInteractionsFresh(false); setTasks([]); setAuthority(null); setError("");
          return;
        }
        const [pending, activeTasks, view] = await Promise.allSettled([
          bots.interactions(chatId), bots.tasks(chatId), bots.authority(agentId),
        ]);
        if (!current) return;
        if (pending.status === "fulfilled") setInteractions(pending.value);
        setInteractionsFresh(pending.status === "fulfilled");
        if (activeTasks.status === "fulfilled") setTasks(activeTasks.value);
        if (view.status === "fulfilled") setAuthority(view.value);
        setError(pending.status === "rejected" || activeTasks.status === "rejected" || view.status === "rejected"
          ? "Bot status could not be loaded. Try again." : "");
      } catch (failure: unknown) {
        console.warn("[chat-agents] Bot status unavailable:", failure instanceof Error ? failure.name : "UnknownError");
        if (current) {
          setInteractionsFresh(false);
          setError("Bot status could not be loaded. Try again.");
        }
      }
    };
    void refresh();
    const timer = setInterval(() => setTick((value) => value + 1), REFRESH_INTERVAL_MS);
    return () => { current = false; clearInterval(timer); };
  }, [agentId, chatId, bots, client, tick, refreshKey, shown]);
  const changeModel = async (selection: CanonicalChatModelSelection) => {
    if (!agent || !client || modelPending || catalogLoading) return;
    const sequence = ++selectionSequence.current;
    setModelPending(true); setError("");
    try {
      const updated = await client.update(agent.id, { selection, baseRevision: agent.revision });
      if (selectionSequence.current !== sequence) return;
      latestRevision.current = updated.revision;
      setAgent(updated); onModelChanged?.();
    } catch (failure: unknown) {
      console.warn("[bots] Model change unavailable:", failure instanceof Error ? failure.name : "UnknownError");
      if (selectionSequence.current === sequence) setError("Could not change the bot model. Refresh and try again.");
    } finally { if (selectionSequence.current === sequence) setModelPending(false); }
  };
  const saveProposal = async () => {
    const proposal = settings.proposal;
    if (!client?.setupChat || !bots || !proposal || agent?.id !== proposal.agentId || !chatId || agent.revision !== proposal.revision) throw new Error("Suggestion unavailable");
    const sequence = selectionSequence.current;
    const [binding, detail] = await Promise.all([bots.directBot(chatId), client.setupChat.detail(chatId)]);
    const fresh = savedBotProposals(detail, chatId, agent.id).find(item => item.proposalId === proposal.proposalId && item.runId === proposal.runId);
    if (sequence !== selectionSequence.current || binding !== agent.id || !fresh || fresh.revision !== proposal.revision
      || JSON.stringify(fresh.patch) !== JSON.stringify(proposal.patch)) throw new Error("Suggestion changed");
    const updated = await client.update(agent.id, { ...fresh.patch, baseRevision: fresh.revision });
    if (sequence === selectionSequence.current) { latestRevision.current = updated.revision; setAgent(updated); setName(updated.name); }
  };
  const editAgent = () => {
    if (client?.setupChat && navigation && agent) navigation.open({ client, view: "library", requestedAgentId: agent.id, onSetup });
    else setShowEdit(true);
  };
  const openAgentApps = navigation && client?.setupChat ? editAgent : agent?.recipeRef ? () => setShowAuthority(true) : undefined;
  const details = shown && agentId && chatId && bots && showAuthority ? <BotDetailsPanel chatId={chatId} agent={agent} agentId={agentId} authority={authority} bots={bots} catalog={catalog} catalogLoading={catalogLoading} pending={modelPending}
    tasks={tasks} onSetup={onSetup} onRefreshCatalog={onRefreshCatalog} hosted={Boolean(detailsContainer)} onModelChange={selection => { void changeModel(selection); }} onClose={() => setShowAuthority(false)} onEdit={editAgent} onChanged={() => setTick(value => value + 1)}/> : null;
  const identity = shown && agentId && chatId && bots ? <div className="matrix-bot-identity-bar flex min-w-0 items-center gap-3 px-3 py-1" data-hosted={headerContainer ? "true" : undefined}>
      {headerLeading}
      <AgentAvatar id={agentId} name={name ?? "Your bot"} size="small" />
      <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold" title={name ?? "Your bot"}>{name ?? "Your bot"}</p>
        <p className="truncate text-xs" style={chatAgentMutedStyle}>{agent ? agent.description || "Bot chat" : "Loading agent details…"}</p></div>
      <button type="button" aria-label="Details" aria-expanded={showAuthority} className={`${chatAgentButtonClass} matrix-bot-identity-details shrink-0`}
        onClick={() => setShowAuthority(value => !value)}>
        <span>Details</span>
        <Info aria-hidden className="matrix-bot-identity-details-icon" size={14} />
      </button>
      {headerActions}
    </div> : null;
  return <BotMessageStateContext.Provider value={shown && agentId && chatId && bots ? { chatId, agentId, agentName: name ?? undefined, ...(agent && settings.proposal ? { settings: { agent, proposal: settings.proposal, save: saveProposal } } : {}),
    ...(agent?.id === agentId && !agent.archived && client && connection && onOpenResourceSettings ? {
      connection: { client, request: connection, openSettings: onOpenResourceSettings, subscribe: subscribeToConnectionChanges, chooseIntegration: openAgentApps },
    } : {}), interactions, interactionsFresh, tasks, error,
    resolve: (interactionId, input) => bots.resolve(chatId, interactionId, input), refresh: () => setTick(value => value + 1) } : null}>
    {identity ? <section aria-label="Bot controls" className="matrix-bot-chat-header" data-bot-header>
    {headerContainer ? createPortal(identity, headerContainer) : identity}
      {details && detailsContainer ? createPortal(details, detailsContainer) : details}
      {settings.error ? <button type="button" className="text-sm underline" onClick={settings.retry}>Reload suggested changes</button> : null}
      {showEdit && agent && client ? <BotEditDialog key={agent.id} agent={agent} client={client} catalog={catalog} catalogLoading={catalogLoading} authority={authority} onClose={() => setShowEdit(false)} onSaved={updated => { latestRevision.current = updated.revision; setAgent(updated); setName(updated.name); }}/>:null}
    </section> : null}
    <RoutineMessageContext.Provider value={shown && agentId ? routineMessages : null}>
      {children ?? (shown && agentId && chatId && bots ? <BotUnassignedMessageBody runIds={[]}/> : null)}
    </RoutineMessageContext.Provider>
  </BotMessageStateContext.Provider>;
}
