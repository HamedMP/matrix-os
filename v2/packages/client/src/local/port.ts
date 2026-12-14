import type {
  AgentLaunch,
  AgentInstallation,
  ComputerId,
  AttachFailure,
  AttachTerminal,
  DisplayFacts,
  LinkStatus,
  LiveEdit,
  LiveEdited,
  SessionId,
  TerminalEnd,
  TerminalFacts,
} from "@mos/contracts";

export type TerminalsAvailability = "desktop" | "needs-desktop";

export type NewTerminal = {
  readonly agent?: AgentLaunch;
  readonly cwd: string | null;
  readonly cols: number;
  readonly rows: number;
  readonly display: DisplayFacts;
};

export type AttachHandlers = {
  readonly onAttached: () => void;
  readonly onData: (bytes: Uint8Array, done: () => void) => void;
  readonly onEnd: (end: TerminalEnd) => void;
  readonly onFailed: (reason: AttachFailure) => void;
};

export type TerminalConnection = {
  readonly write: (data: string | Uint8Array) => void;
  readonly resize: (cols: number, rows: number) => void;
  readonly focus: (focused: boolean) => void;
  readonly facts: (display: DisplayFacts) => void;
  readonly detach: () => void;
};

export class TerminalsError extends Error {
  constructor(readonly reason: "unavailable" | "rejected" | "conflict") {
    super(`terminals: ${reason}`);
  }
}

export type TerminalsPort = {
  readonly availability: TerminalsAvailability;
  readonly status: () => LinkStatus;
  readonly facts: () => readonly TerminalFacts[];
  readonly subscribe: (onChange: () => void) => () => void;
  readonly listAgents?: (computerId: ComputerId) => Promise<readonly AgentInstallation[]>;
  readonly start: (input: NewTerminal) => Promise<SessionId>;
  readonly editLive?: (edit: LiveEdit) => Promise<LiveEdited>;
  readonly saveImage: (sessionId: SessionId, image: Blob) => Promise<string>;
  readonly rename: (sessionId: SessionId, title: string) => Promise<void>;
  readonly end: (sessionId: SessionId) => Promise<void>;
  readonly attach: (params: AttachTerminal, handlers: AttachHandlers) => TerminalConnection;
  readonly retry: () => void;
  readonly quit: (endTerminals: boolean) => void;
};
