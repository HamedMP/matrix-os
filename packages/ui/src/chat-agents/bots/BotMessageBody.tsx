import { BotSettingsProposal } from "./BotSettingsProposal.js";
import { BotMessageStateContext, selectBotMessageBody } from "./bot-message-state.js";
import { SavedBotConnectionAction } from "./BotConnectionRequest.js";
import { useContext } from "react";
import { InteractionCard } from "./InteractionCard.js";
import { BotCurrentTaskStatus, currentBotAttentionTask } from "./BotCurrentTaskStatus.js";

function MessageBody({ runIds, requestIds = [], unassigned = false }: {
  runIds: readonly string[]; requestIds?: readonly string[]; unassigned?: boolean;
}) {
  const state = useContext(BotMessageStateContext);
  if (!state) return null;
  const body = selectBotMessageBody(state, runIds, unassigned);
  // A native input can coexist with Bot permissions; suppress only the identical request.
  const interactions = body.interactions.filter(interaction => !requestIds.includes(interaction.interactionId));
  const error = state.error && (unassigned ? !state.tasks.some(task => task.runId && runIds.includes(task.runId))
    : body.tasks.length > 0);
  const settings = state.settings;
  const showSettings = settings && settings.proposal.chatId === state.chatId && settings.proposal.agentId === state.agentId
    && (unassigned ? !runIds.includes(settings.proposal.runId) : runIds.includes(settings.proposal.runId));
  const connection = state.connection;
  const showConnection = connection && connection.request.chatId === state.chatId && connection.request.agentId === state.agentId
    && (unassigned ? !runIds.includes(connection.request.runId) : runIds.includes(connection.request.runId));
  if (!showConnection && !interactions.length && !currentBotAttentionTask(body.tasks) && !error && !showSettings) return null;
  return <div data-bot-message-state className="grid min-w-0 gap-3 py-2">
    {showConnection ? <SavedBotConnectionAction key={connection.request.runId} {...connection} /> : null}
    {showSettings ? <BotSettingsProposal key={settings.proposal.proposalId} {...settings} /> : null}
    {interactions.map(interaction => <InteractionCard key={interaction.interactionId} interaction={interaction}
      agentName={state.agentName}
      actionsAvailable={state.interactionsFresh} onResolve={input => state.resolve(interaction.interactionId, input)} onResolved={state.refresh}/>)}
    <BotCurrentTaskStatus tasks={body.tasks}/>
    {error ? <p role="alert" className="text-xs">{state.error}</p> : null}
  </div>;
}
export function BotRunMessageBody(props: { runIds: readonly string[]; requestIds?: readonly string[] }) {
  return <MessageBody {...props}/>;
}
/** Older or truncated histories retain actionable requests in an explicit assistant transcript row. */
export function BotUnassignedMessageBody(props: { runIds: readonly string[]; requestIds?: readonly string[] }) {
  return <div data-agent-message-body="unassigned" className="min-w-0"><MessageBody {...props} unassigned/></div>;
}
