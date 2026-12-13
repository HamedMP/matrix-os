import type { BrowserPermissionClient } from "@matrix-os/ui";
import type { BrowserPermissionChoice, CanonicalChatApprovalView } from "@matrix-os/contracts";
import type { ChatSubagent, CanonicalChatApprovalDecision, ImportedChatAssetRef } from "@matrix-os/contracts";
import type { ChatRunContext, CanonicalChatExecutionRootRef, CanonicalChatInputView, CanonicalSubmitChatInputRequest } from "@matrix-os/contracts";
import type { ReactNode } from "react";
export type ConversationMessageRole = "user" | "assistant";

export interface ConversationAttachmentPresentation {
  id: string;
  label: string;
  kind: "file" | "resource" | "invocation";
}

export type ConversationMessageContentPresentation =
  | { kind: "text"; text: string }
  | { kind: "reference"; id: string; referenceKind: "file" | "resource" | "invocation"; label: string; path?: string; importAsset?: ImportedChatAssetRef }
  | { kind: "image"; id: string; label: string; src: string; path?: string; importAsset?: ImportedChatAssetRef };

export interface ConversationMessagePresentation {
  scheduledMessage?: import("@matrix-os/ui/chat-scheduled-message").ScheduledMessagePresentation;
  kind: "message";
  id: string;
  role: ConversationMessageRole;
  phase: "commentary" | "final";
  markdown: string;
  copyText: string;
  timestamp: number;
  /** The live event stream already delivered content for this message. */
  wasStreamed?: boolean;
  content?: ConversationMessageContentPresentation[];
  /** @deprecated Use references for new provider-neutral projections. */
  attachments?: ConversationAttachmentPresentation[];
  references?: ConversationAttachmentPresentation[];
}

export type ConversationActionPresentation =
  | { kind: "retry"; turnId: string; label: string }
  | { kind: "recovery"; recovery: Exclude<import("@matrix-os/contracts").CanonicalChatFailureActionKind, "retry">; label: string }
  | { kind: "approval"; browserChoice?: BrowserPermissionChoice; requestId: string; decision: "approve" | "approve_for_session" | "decline" | "cancel"; label: string }
  | { kind: "input"; requestId: string; label: string };

export type ConversationActivityKind =
  | "phase"
  | "reasoning"
  | "plan"
  | "command"
  | "file_change"
  | "mcp_tool"
  | "dynamic_tool"
  | "delegation"
  | "web_search"
  | "image_inspection"
  | "image_generation"
  | "read"
  | "edit"
  | "search"
  | "tool";
export type ConversationActivityState = "running" | "completed" | "partial" | "stopped" | "failed";

export interface ConversationActivityPresentation {
  subagent?: ChatSubagent;
  id: string;
  kind: ConversationActivityKind;
  state: ConversationActivityState;
  label: string;
  preview?: string;
  previewKind?: "command" | "path" | "text";
  copyText?: string;
  detail?: string;
  /** First event for this step (ISO); with `endedAt` the row shows its duration (Figma 3b.3). */
  startedAt?: string;
  /** Last event once the step settled; absent while it runs. */
  endedAt?: string;
}

export interface ConversationActivityGroupPresentation {
  kind: "activity-group";
  id: string;
  activities: ConversationActivityPresentation[];
  timestamp?: number;
  sequence?: number;
}

export interface ConversationNoticePresentation {
  kind: "notice";
  id: string;
  phase: "commentary" | "final";
  failureCode?: import("@matrix-os/contracts").CanonicalChatSafeError["code"];
  tone: "neutral" | "info" | "success" | "warning" | "stopped" | "failed";
  label: string;
  bodyFormat?: "plain";
  markdown: string;
  timestamp: number;
  actions?: ConversationActionPresentation[];
}

export interface ConversationRequestPresentation {
  browserApproval?: CanonicalChatApprovalView;
  kind: "request";
  id: string;
  phase: "commentary" | "final";
  input?: CanonicalChatInputView;
  requestKind: "approval" | "input";
  requestId: string;
  runId?: string;
  decision?: CanonicalChatApprovalDecision;
  reason?: "expired";
  state: "waiting" | "resolved";
  label: string;
  detail?: string;
  risk?: "low" | "medium" | "high";
  timestamp: number;
  actions?: ConversationActionPresentation[];
}

/**
 * The single registry for provider-neutral transcript rows. MAT-458 can add
 * reasoning, plan, delegation, approval, and user-input variants here and in
 * the shared renderer without creating provider-owned visual components.
 */
export interface ConversationWorkPresentationMap {
  message: ConversationMessagePresentation;
  "activity-group": ConversationActivityGroupPresentation;
  notice: ConversationNoticePresentation;
  request: ConversationRequestPresentation;
}

export type ConversationWorkPresentation =
  ConversationWorkPresentationMap[keyof ConversationWorkPresentationMap];

export type ConversationTurnTimelinePresentation =
  | { kind: "work"; item: ConversationWorkPresentation }
  | { kind: "user-followup"; message: ConversationMessagePresentation };

export interface ConversationTurnPresentation {
  /** A committed reply to a verified automatic Slack summary input. */
  automaticSlackSummary?: true;
  /** This compact notice does not need a work receipt. */
  skipWorkReceipt?: true;
  /** Persisted request identity; paired with a durable occurrence for display only. */
  routineRequestId?: string;
  /** A real persisted source message, grouped for layout only; never a canonical Turn/Run. */
  routineReceipt?: {receipt:import("@matrix-os/contracts").RoutineChatReceiptPart;text:string};
  /** All attempts belong to this persisted turn; Bot tasks bind by run ID. */
  runIds?: string[];
  agentLabel?: string;
  runContext?: ChatRunContext;
  executionRoot?: CanonicalChatExecutionRootRef;
  id: string;
  startedAt: number;
  endedAt: number;
  active: boolean;
  user?: ConversationMessagePresentation;
  userFollowups?: ConversationMessagePresentation[];
  work: ConversationWorkPresentation[];
  timeline?: ConversationTurnTimelinePresentation[];
  expandedByDefault?: boolean;
  final?: ConversationMessagePresentation | ConversationNoticePresentation | ConversationRequestPresentation;
}

export interface ConversationPresentationCallbacks {
  openChat?: (chatId:string)=>void;
  browserChatId?: string;
  browserPermissions?: BrowserPermissionClient;
  openPermissionMode?: () => void;
  renderCredentialMarker?: (message: ConversationMessagePresentation, offset: number, marker: string, number: number) => ReactNode;
  copyText: (text: string) => Promise<void>;
  /** WS-5 message action bar (Fork · Rewind · Reply), rendered before Copy. */
  renderMessageActions?: (message: ConversationMessagePresentation) => ReactNode;
  /** WS-5 reply meta row under a settled reply (Figma 34.12: copy · model · run time); null for any other message. */
  renderMessageMeta?: (message: ConversationMessagePresentation) => ReactNode;
  /** WS-5 always-visible content after a message (the rewind marker). */
  renderMessageAfter?: (message: ConversationMessagePresentation) => ReactNode;
  /** WS-5 Plan card (Figma 83.5): replaces a waiting Plan reply's body; null keeps the reply as rendered. */
  renderPlanReply?: (message: ConversationMessagePresentation, body: ReactNode) => ReactNode | null;
  loadImage?: (src: string) => Promise<Blob>;
  loadFileImage?: (path: string, executionRoot?: CanonicalChatExecutionRootRef) => Promise<Blob>;
  fileImageKey?: (path: string, executionRoot?: CanonicalChatExecutionRootRef) => string;
  resolveApp?: (path: string, executionRoot?: CanonicalChatExecutionRootRef) => { name: string } | null;
  openApp?: (path: string, executionRoot?: CanonicalChatExecutionRootRef) => boolean;
  submitInput?: (runId: string, requestId: string, input: Omit<CanonicalSubmitChatInputRequest, "clientRequestId">) => Promise<boolean>;
  performAction?: (action: ConversationActionPresentation, input?: string) => Promise<void>;
  canPerformAction?: (action: ConversationActionPresentation) => boolean;
  permissionMode?: string;
  onPermissionMode?: (mode: "supervised" | "full_access") => void;
  onTryAgain?: (prompt: string) => void;
  openFile?: (path: string, executionRoot?: CanonicalChatExecutionRootRef) => boolean;
  openImportedAsset?: (asset: ImportedChatAssetRef) => Promise<void>;
  openAttachment?: (path: string) => boolean;
  openWebLink?: (url: string) => boolean;
}
