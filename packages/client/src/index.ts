export { createMatrixClient, type MatrixClient, type MatrixClientOptions, type ClientCapabilities, type SystemDescription } from "./client.js";
export { httpTransport, type ClientAuth, type HttpTransportOptions } from "./transport-http.js";
export { DEFAULT_CALL_TIMEOUT_MS, MAX_CALL_TIMEOUT_MS, type CallOptions, type ClientTransport } from "./transport.js";
export {
  CLIENT_ERROR_CODES, CLIENT_ERROR_MESSAGES, GENERIC_ERROR_MESSAGE, MatrixClientError, clientErrorMessage, isMatrixClientError,
  type ClientErrorCode,
} from "./errors.js";
export { createConnectionMonitor, OFFLINE_AFTER_MS, RECONNECTING_AFTER_MS, type ConnectionMonitor, type ConnectionState } from "./connection.js";
export type { ClientFlags } from "./flags.js";
export { computerAgentsSocketFor } from "./agents-socket.js";
export type { Computer, ComputersNamespace, ComputersPage } from "./computers.js";
export { MAX_COMPUTER_CLIENTS, type ComputerClient, type SubscribeFn, type SubscribeHandlers } from "./computer-client.js";
export { MAX_STREAM_MS, STREAM_SILENCE_MS, sseConnector } from "./stream-sse.js";
export type { GatewayCallName, GatewayNamespaces, PlatformCallName, PlatformNamespaces } from "./namespaces.js";
export {
  RESUME_BACKOFF_INITIAL_MS, RESUME_BACKOFF_MAX_MS, subscribeWithResume,
  type StreamConnection, type StreamConnector, type StreamHandlers, type SubscribeOptions, type Subscription,
} from "./subscribe.js";
export { createViewStateSync, VIEW_STATE_DEBOUNCE_MS, type ViewStateApi, type ViewStateSync } from "./views.js";
export { createTokenAuth, EXCHANGE_TIMEOUT_MS } from "./transport-token.js";
export type { TerminalAttach, TerminalAttachHandlers, TerminalConnection } from "./terminal-socket.js";
export type { TokensNamespace } from "./tokens.js";
// Domain modules (spec 2773 S7): one export line each, owned by the domain workstream.
export type { BrowserRunsClient } from "./browser/runs-client.js"; // WS-9 agent browser use
export { createAgentsMissionClient, createMissionHumanTransport, type AgentsMissionClient, type MissionHumanTransport } from "./agents/mission-client.js"; // WS-4 mission control
export type { AcademyClient, AcademyOrgClient, AcademyWorkshopClient } from "./academy/academy-client.js"; // WS-18 Academy
export { academyClientFrom, academyOrgClientFrom, type AcademyGateway, type AcademyOrgGateway } from "./academy/academy-gateway.js";
export { browserRunsClientFor, type BrowserRunsCaller } from "./browser/runs-transport.js";
export type { ComputeNodesClient } from "./compute/compute-nodes-client.js"; // spec 2798 compute nodes
export type { SetupImportClient } from "./imports/setup-import-client.js"; // spec 2798 setup import
export { listChatDefaultProjects, type ChatDefaultProject } from "./account/chat-default-projects.js";
export { listActiveGatewayIntegrations, type GatewayIntegrationInventoryTransport } from "./account/gateway-integrations.js";
export { readBotRecipeSetupContext } from "./bots/recipe-setup-context.js";
export {
  createStudioScheduleGateway, createStudioTaskGateway, StudioGatewayError,
  type StudioRequest, type StudioScheduleGateway, type StudioTaskGateway,
} from "./studio/schedule-gateways.js";
export {
  createStudioSourceControlGateway, StudioSourceControlGatewayError,
  type StudioSourceControlGateway, type StudioSourceControlProject,
} from "./studio/source-control-gateway.js";
export {
  createGatewayFolderBrowser, studioFolderMetadataPath, type GatewayFolderBrowser, type GatewayFolderBrowserRequest, type GatewayFolderOpenResult,
} from "./studio/folder-browser-gateway.js";
export { teamSharingPaths } from "./collaboration/team-sharing.js";
export { createTeamTerminalRequests, readTeamShareOrganization, type TeamShareOrganizationDirectory } from "./collaboration/team-terminal.js";
export {
  prepareStudioTeamTerminalShare, prepareTeamTerminal, publishStudioTeamTerminalShare, readTeamTerminalSharePreflight, TeamShareError,
  type TeamTerminalPreparationApi, type TeamTerminalShareResource, type TeamTerminalShareSelection,
} from "./collaboration/team-terminal-share.js";

export { readChatApprovalDiff, type ChatApprovalDiffRef, type ReadChatApprovalDiff } from "./chat/approval-diff.js";
export { createBoundFolderChat } from "./chat/folder-chat.js";
export { createAccountEventsClient, type AccountEventsClient } from "./accounts/account-events-client.js";
export { createAccountPoolClient, PoolConflictError, POOL_POLICY_PREFER, type AccountPoolClient } from "./accounts/pool-client.js";
export { computeNodesClientFromPlatform, ComputePlatformHttpError, type ComputePlatformTransport } from "./compute/platform-client.js";
export { createDiscoveryClient, DELETE_CONFIRMATION, DISCOVERY_REQUEST_TIMEOUT_MS, DiscoveryClientError, type DiscoveryClient, type DiscoveryClientOptions } from "./discovery/discovery-client.js";
export { createGrowthClient, createGatewayGrowthClient, GrowthClientError, type GrowthClient, type GatewayGrowthClient, type GrowthClientOptions } from "./growth/growth-client.js";
export { createMessagingClient, createFetchMessagingTransport, MessagingRequestError, type MessagingClient, type MessagingTransport, type SlackRoutesUpdateResult } from "./messaging/messaging-client.js";
export { guardedTerminalEndPath } from "./studio/terminal-end.js";
export {
  createAgentsClient, AgentsClientError, REQUEST_TIMEOUT_MS as AGENTS_REQUEST_TIMEOUT_MS,
  type AgentsClient, type AgentsRunningOperations, type AgentsSocket, type AgentsTransport, type RunningChats,
} from "./agents/agents-client.js";
export { randomRequestId } from "./agents/request-id.js";
export { studioPreferenceClient, fetchMainGatewayJson, type StudioPreferenceResource, type MainGatewayJson, type RevisionedPreference } from "./studio/preferences-client.js";
export { loadSystemSummary, startComputerUpdate, type SystemJsonGet, type SystemJsonPost, type SystemSummary, type SystemComputerVersion } from "./system/system-client.js";
export { createChatDefaultsClient, subscribeChatDefaultsChanges, type ChatDefaultsClient } from "./chat/chat-defaults-client.js";
export { COMPUTER_DEFAULTS_PATH, createComputerDefaultsClient } from "./studio/computer-defaults-client.js";
export { readTerminalEngineStatus, type EngineStatusRequest } from "./studio/terminal-engine.js";
