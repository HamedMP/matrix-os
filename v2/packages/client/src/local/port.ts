import type {
  AgentLaunch,
  AgentInstallation,
  ComputerId,
  StartTerminal,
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
  readonly editor?: NonNullable<StartTerminal["editor"]>;
  readonly agent?: AgentLaunch;
  readonly cwd: string | null;
  readonly cols: number;
  readonly rows: number;
  readonly display: DisplayFacts;
};

export type AttachHandlers = {
  readonly onResize?: (cols: number, rows: number) => void;
  readonly onAttached: () => void;
  readonly onData: (bytes: Uint8Array, done: () => void) => void;
  readonly onEnd: (end: TerminalEnd) => void;
  readonly onFailed: (reason: AttachFailure) => void;
};

export type TerminalConnection = {
  readonly browse?: (url: string) => void;
  readonly copy?: (text: string) => void;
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
  readonly saveHistory?: (sessionId: SessionId, history: Blob) => Promise<string>;
  readonly saveImage: (sessionId: SessionId, image: Blob) => Promise<string>;
  readonly rename: (sessionId: SessionId, title: string) => Promise<void>;
  readonly end: (sessionId: SessionId) => Promise<void>;
  readonly attach: (params: AttachTerminal, handlers: AttachHandlers) => TerminalConnection;
  readonly retry: () => void;
  readonly quit: (endTerminals: boolean) => void;
};
