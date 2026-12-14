import type {
  AttachmentData,
  AttachmentId,
  ChatSession,
  ComputerId,
  DiffResult,
  FolderPath,
  HarnessCommands,
  HarnessKind,
  HarnessStatus,
  ImageAttachment,
  ProjectId,
  SearchFilesResult,
  UploadAttachment,
  RequestId,
  Selection,
  SessionId,
  StreamItem,
  TurnId,
} from "@mos/contracts";

export type ChatsAvailability = "available" | "desktop-only";

export type ChatFailure = "unavailable" | "rejected" | "timeout" | "restarted";

export class ChatError extends Error {
  readonly reason: ChatFailure;
  constructor(reason: ChatFailure, message: string) {
    super(message);
    this.name = "ChatError";
    this.reason = reason;
  }
}

export type TurnRef = { readonly sessionId: SessionId; readonly turnId: TurnId };

export type StartChatInput = {
  readonly computerId: ComputerId;
  readonly projectId: ProjectId | null;
  readonly selection: Selection;
  readonly text: string;
  readonly attachments: readonly AttachmentId[];
  readonly cwd: FolderPath | null;
  readonly forkFrom: SessionId | null;
  readonly clientRequestId: string;
};

export type SendMessageInput = {
  readonly sessionId: SessionId;
  readonly text: string;
  readonly attachments: readonly AttachmentId[];
  readonly selection: Selection;
  readonly clientRequestId: string;
};

export type CommandsInput = { readonly harness: HarnessKind; readonly cwd: FolderPath | null };

export type AnswerInput = {
  readonly sessionId: SessionId;
  readonly requestId: RequestId;
  readonly decision: "approve" | "deny";
};

export type ChatSubscription = {
  readonly afterSeq: () => number | null;
  readonly onItem: (item: StreamItem) => void;
};

export type ChatsPort = {
  readonly availability: ChatsAvailability;
  readonly harnesses: (computerId: ComputerId) => Promise<readonly HarnessStatus[]>;
  readonly startChat: (input: StartChatInput) => Promise<TurnRef>;
  readonly sendMessage: (input: SendMessageInput) => Promise<TurnRef>;
  readonly stopTurn: (turn: TurnRef) => Promise<void>;
  readonly retryTurn: (turn: TurnRef & { readonly selection: Selection }) => Promise<TurnRef>;
  readonly answerRequest: (input: AnswerInput) => Promise<void>;
  readonly subscribe: (sessionId: SessionId, subscription: ChatSubscription) => () => void;
  readonly listSessions: (computerId: ComputerId) => Promise<readonly ChatSession[]>;
  readonly uploadAttachment: (input: UploadAttachment) => Promise<ImageAttachment>;
  readonly readAttachment: (id: AttachmentId) => Promise<AttachmentData>;
  readonly commands: (input: CommandsInput) => Promise<HarnessCommands>;
  readonly searchFiles: (cwd: FolderPath, query: string) => Promise<SearchFilesResult>;
  readonly readDiff: (cwd: FolderPath) => Promise<DiffResult>;
};

export type ComputerChats = Omit<ChatsPort, "harnesses" | "listSessions"> & {
  readonly harnesses: () => Promise<readonly HarnessStatus[]>;
  readonly listSessions: () => Promise<readonly ChatSession[]>;
};

export type ChatRouter = (computerId: ComputerId) => ComputerChats;

export type DesktopChatBridge = {
  readonly requestPort: (id: string) => void;
};

export const chatChannels = { port: "chat:port" } as const;

export const chatPortMessage = "mos:chat-port";
