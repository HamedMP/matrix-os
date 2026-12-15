import { z } from "zod";

import { SessionTreeFields } from "./agents.ts";
import { ComputerId, SessionId } from "./ids.ts";

export const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const Cols = z.int().min(1).max(1000);
export const Rows = z.int().min(1).max(500);
const CellSize = z.int().min(1).max(512);

export const DisplayFacts = z.strictObject({
  fg: Hex,
  bg: Hex,
  cursor: Hex,
  cell: z.tuple([CellSize, CellSize]),
});
export type DisplayFacts = z.infer<typeof DisplayFacts>;

export const CoreState = z.enum(["starting", "ready", "unavailable", "incompatible"]);
export type CoreState = z.infer<typeof CoreState>;

export const CoreStatus = z.strictObject({
  state: CoreState,
  version: z.string().max(32).nullable(),
});
export type CoreStatus = z.infer<typeof CoreStatus>;

const Cwd = z
  .string()
  .max(4096)
  .refine((value) => !value.includes("\0"));

export const AgentLaunch = z.strictObject({
  id: z.enum([
    "claude",
    "codex",
    "opencode",
    "pi",
    "omp",
    "cursor",
    "antigravity",
    "kiro",
    "muse",
    "gemini",
    "copilot",
    "grok",
    "kimi",
    "qwen",
    "droid",
    "devin",
    "amp",
    "cline",
    "kilo",
    "qodercli",
    "hermes",
    "letta",
    "mastracode",
    "maki",
  ]),
  reference: z
    .string()
    .min(1)
    .max(4096)
    .refine((v) => !/\p{Cc}/u.test(v))
    .nullable(),
});
export type AgentLaunch = z.infer<typeof AgentLaunch>;

export const StartTerminal = z.strictObject({
  computerId: ComputerId,
  agent: AgentLaunch.optional(),
  editor: z
    .strictObject({
      path: z
        .string()
        .min(1)
        .max(4096)
        .refine((value) => !/\p{Cc}/u.test(value)),
      line: z.int().min(1).max(99_999_999),
      column: z.int().min(1).max(99_999_999),
    })
    .optional(),
  cwd: Cwd.nullable(),
  cols: Cols,
  rows: Rows,
  display: DisplayFacts,
});
export type StartTerminal = z.infer<typeof StartTerminal>;

export const StartedTerminal = z.strictObject({ sessionId: SessionId });
export type StartedTerminal = z.infer<typeof StartedTerminal>;

export const AttachTerminal = z.strictObject({
  sessionId: SessionId,
  cols: Cols,
  rows: Rows,
  fullHistory: z.boolean().optional(),
  history: z.int().min(0).max(10_000),
  display: DisplayFacts,
});
export type AttachTerminal = z.infer<typeof AttachTerminal>;

export const AttachedTerminal = z.strictObject({ channel: z.int().min(1).max(0xffff_ffff) });
export type AttachedTerminal = z.infer<typeof AttachedTerminal>;

export const TerminalEndReason = z.enum(["exited", "ended", "engine-restarted", "lost"]);
export type TerminalEndReason = z.infer<typeof TerminalEndReason>;

export const TerminalEnd = z.strictObject({
  reason: TerminalEndReason,
  exitCode: z.int().nullable(),
});
export type TerminalEnd = z.infer<typeof TerminalEnd>;

export const TerminalTitle = z
  .string()
  .max(120)
  .refine((value) => value.trim().length > 0 && !/\p{Cc}/u.test(value));

export const RenameTerminal = z.strictObject({ sessionId: SessionId, title: TerminalTitle });
export type RenameTerminal = z.infer<typeof RenameTerminal>;

export const EndTerminal = z.strictObject({ sessionId: SessionId });
export type EndTerminal = z.infer<typeof EndTerminal>;

export const AgentState = z.enum(["working", "needs-you", "done", "idle", "failed"]);
export type AgentState = z.infer<typeof AgentState>;

export const TerminalAgent = z.strictObject({
  harness: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,39}$/),
  state: AgentState,
  detail: z.string().max(200).nullable(),
});
export type TerminalAgent = z.infer<typeof TerminalAgent>;

export const TerminalProcess = z.strictObject({
  name: z.string().max(64),
  argv: z.array(z.string().max(256)).max(8),
});
export type TerminalProcess = z.infer<typeof TerminalProcess>;

export const TerminalFacts = z.strictObject({
  parentId: SessionTreeFields.parentId,
  childKind: SessionTreeFields.childKind,
  startedAt: SessionTreeFields.startedAt,
  resume: AgentLaunch.optional(),
  size: z.strictObject({ cols: Cols, rows: Rows }).optional(),
  sessionId: SessionId,
  title: z.string().max(240),
  name: z.string().max(120).nullable(),
  process: TerminalProcess.nullable(),
  cwd: Cwd.nullable(),
  agent: TerminalAgent.nullable(),
  turn: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export type TerminalFacts = z.infer<typeof TerminalFacts>;

export const TerminalFactsList = z.strictObject({ terminals: z.array(TerminalFacts).max(256) });
export type TerminalFactsList = z.infer<typeof TerminalFactsList>;

export const CoreHello = z.object({
  generation: z.literal(1),
  framed: z.literal(true),
  computerId: ComputerId,
  methods: z.array(z.string().max(64)).max(64),
  features: z.array(z.string().max(64)).max(64),
  version: z.string().max(32),
});
export type CoreHello = z.infer<typeof CoreHello>;

export const frameKind = { data: 0, credit: 1, close: 2, resize: 3, focus: 4, facts: 5 } as const;

export const creditWindow = 256 * 1024;

export const maxImageBytes = 8 * 1024 * 1024;
export const imageChunkBytes = 256 * 1024;
export const maxHistoryBytes = 32 * 1024 * 1024;
const upload = (max: number, transfer: z.ZodString) =>
  z
    .strictObject({
      sessionId: SessionId,
      transfer,
      offset: z
        .int()
        .min(0)
        .max(max - 1),
      data: z.instanceof(Uint8Array).refine((value) => value.length > 0 && value.length <= imageChunkBytes),
      done: z.boolean(),
    })
    .refine(({ offset, data }) => offset + data.length <= max);
export const TerminalImage = upload(maxImageBytes, z.string().regex(/^img_[a-z0-9-]{1,64}$/));
export const TerminalHistory = upload(maxHistoryBytes, z.string().regex(/^txt_[a-z0-9-]{1,64}$/));
export const ImageSaved = z.strictObject({
  path: z
    .string()
    .startsWith("/")
    .max(4096)
    .refine((value) => !/\p{Cc}/u.test(value))
    .nullable(),
});
