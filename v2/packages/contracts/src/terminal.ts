import { z } from "zod";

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

export const StartTerminal = z.strictObject({
  computerId: ComputerId,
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
