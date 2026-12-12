import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ScheduleBotPicker } from "./bots/ScheduleBotPicker.js";
import { ScheduleCenter } from "./bots/ScheduleCenter.js";
import { ChatAgentsPanel } from "./ChatAgentsEntry.js";
import type { AgentSetupResource } from "./AgentSetupResources.js";
import { useChatAgentsNavigation } from "./ChatAgentsNavigation.js";
import type { ChatAgentClient, StartAgentChat } from "./client.js";
import type { AgentProviderCatalogSource } from "./use-agent-provider-catalog.js";

/** An explicit renderer action, released only when the target owner Chat can show it. */
export interface OwnerAgentCreationRequest {
  consume(): boolean;
  onSetup?: () => void;
  onStartChat?: StartAgentChat;
}

export function ChatAgentsContent({ onOpenResourceSettings, resourceSettingsOpen, client, scopeKey, onOpenBotChat, hostedChrome = false, providerCatalog, headerLeading, agentCreation, children }: {
  onOpenResourceSettings?: (resource: AgentSetupResource) => void; hostedChrome?: boolean; client?: ChatAgentClient; scopeKey: string; onOpenBotChat?: (chatId: string) => void;
  providerCatalog?: AgentProviderCatalogSource;
  resourceSettingsOpen?: boolean;
  /** Host controls before the Agents title, such as Web's Chat sidebar toggle. */
  headerLeading?: ReactNode;
  agentCreation?: OwnerAgentCreationRequest;
  children: ReactNode;
}) {
  const navigation = useChatAgentsNavigation();
  const [previousScope, setPreviousScope] = useState({ scopeKey, client });
  const scopeChanged = previousScope.scopeKey !== scopeKey || previousScope.client !== client;
  const opened = !scopeChanged && navigation?.opened?.client === client ? navigation?.opened : null;
  const close = navigation?.close;
  const [scheduleIntent, setScheduleIntent] = useState<{client: ChatAgentClient; generation: number} | null>(null);
  const setTitle = navigation?.setTitle, generation = navigation?.generation;
  const onTitleChange = useCallback((title: "Your AI team" | "New agent" | "Edit agent") => {
    if (client && generation !== undefined) setTitle?.(client, generation, title);
  }, [client, generation, setTitle]);
  // Hold the changed route closed until its old Agents surface has been released.
  if (scopeChanged && !navigation?.opened) setPreviousScope({ scopeKey, client });
  useEffect(() => { if (scopeChanged) close?.(); }, [scopeChanged, close]);
  const open = navigation?.open;
  const creationAlreadyOpen = opened?.view === "recipes" || opened?.title === "New agent";
  useEffect(() => {
    if (scopeChanged || !open || !client?.setupChat || !agentCreation?.consume()) return;
    if (creationAlreadyOpen) return;
    open({ client, view: "recipes", onSetup: agentCreation.onSetup, onStartChat: agentCreation.onStartChat });
  }, [scopeChanged, open, client, agentCreation, creationAlreadyOpen]);
  return <>
    <div hidden={Boolean(opened)} inert={Boolean(opened)} style={{ display: opened ? "none" : "flex" }}
      className="min-h-0 min-w-0 flex-1">
      {children}
    </div>
    {opened?.view === "schedules" ? <ScheduleCenter key={scopeKey} client={opened.client} headerLeading={headerLeading} onOpenBotChat={onOpenBotChat} onNewSchedule={trigger => { navigation?.open({ ...opened, view: "library" }, trigger); if (navigation) setScheduleIntent({client: opened.client, generation: navigation.getGeneration()}); }} onClose={() => close?.(true)}/> : opened?.view === "library" && scheduleIntent?.client === opened.client && scheduleIntent.generation === generation ? <ScheduleBotPicker key={scopeKey} client={opened.client} onOpen={onOpenBotChat} onDone={() => close?.()}
      onBack={trigger => navigation?.open({...opened, view: "schedules"}, trigger)} onManage={() => setScheduleIntent(null)}/> : opened ? <ChatAgentsPanel client={opened.client} view={opened.view} onStartChat={opened.onStartChat} onSetup={opened.onSetup}
      onOpenResourceSettings={onOpenResourceSettings} resourceSettingsOpen={resourceSettingsOpen} requestedAgentId={opened.requestedAgentId} requestedRecipeId={opened.requestedRecipeId} onRequestedRecipeResult={opened.onRequestedRecipeResult}
      providerCatalog={providerCatalog}
      hostedChrome={hostedChrome} headerLeading={headerLeading} onTitleChange={onTitleChange} onOpenBotChat={onOpenBotChat} onClose={() => close?.(true)} /> : null}
  </>;
}
