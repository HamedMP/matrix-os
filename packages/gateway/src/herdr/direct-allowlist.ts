import { z } from "zod/v4";
import { HERDR_LABEL, MATRIX_OWNER_VALUE } from "@matrix-os/contracts/herdr-direct";
import { HC_FRAME, type HcFrame } from "@matrix-os/herdr-core-client/protocol";

export const HERDR_DIRECT_MAX_FRAME = 1024 * 1024;
const ADDRESS = /^t[0-9a-z]{1,10}$/;
const Terminal = z.string().regex(ADDRESS);
const Size = z.number().int().min(1).max(0xffff);
const Seconds = z.number().positive().max(60);
const RGB = z.string().regex(/^#[0-9a-f]{6}$/i);
const Display = z.strictObject({
  fg: RGB.optional(), bg: RGB.optional(), cursor: RGB.optional(),
  cell: z.tuple([Size, Size]).optional(),
});
const TerminalOnly = z.strictObject({ terminal: Terminal });
const Labels = z.record(z.string().min(1).max(128), z.string().max(256))
  .refine((value) => Object.keys(value).length <= 16);
const methodParams = {
  "terminal.list": z.strictObject({ all: z.boolean().optional(), labels: Labels.optional() }),
  "terminal.get": TerminalOnly,
  "terminal.attach": TerminalOnly.extend({
    cols: Size, rows: Size,
    history: z.number().int().nonnegative().max(10_000).optional(),
    observe: z.boolean().optional(), resumed: z.boolean().optional(),
    resize_notifications: z.boolean().optional(), display: Display.optional(),
  }),
  "terminal.send": TerminalOnly.extend({
    text: z.string().max(64 * 1024), force: z.boolean().optional(),
    if: z.enum(["idle", "working"]).optional(), wait: z.boolean().optional(), timeout: Seconds.optional(),
  }),
  "terminal.keys": TerminalOnly.extend({ keys: z.array(z.string().min(1).max(64)).min(1).max(128) }),
  "terminal.interrupt": TerminalOnly.extend({ timeout: Seconds.optional() }),
  "terminal.wait": TerminalOnly.extend({ timeout: Seconds.optional(), output: z.string().max(4_096).optional() }),
  "terminal.read": TerminalOnly.extend({ lines: z.number().int().nonnegative().max(10_000).optional() }),
  "events.subscribe": z.strictObject({ terminal: Terminal.optional(), labels: Labels.optional() }),
} as const;

export type DirectMethod = keyof typeof methodParams;
export const DIRECT_METHODS = Object.keys(methodParams);
export const RpcEnvelope = z.strictObject({
  jsonrpc: z.literal("2.0"), id: z.number().int().nonnegative(),
  method: z.string().min(1).max(64), params: z.unknown().optional(),
});
export const ClientHello = RpcEnvelope.extend({
  method: z.literal("hello"), params: z.strictObject({ framed: z.literal(true) }),
});
export const CoreHello = z.object({
  jsonrpc: z.literal("2.0"), id: z.literal(1),
  result: z.object({ version: z.string().min(1).max(32), generation: z.literal(1), framed: z.literal(true) }),
});

export function isDirectMethod(method: string): method is DirectMethod {
  return Object.hasOwn(methodParams, method);
}

export function parseMethodParams(method: DirectMethod, raw: unknown) {
  return methodParams[method].safeParse(raw === undefined ? {} : raw);
}

export function selectMatrixLabels(labels: Record<string, string> | undefined) {
  return { ...labels, [HERDR_LABEL.owner]: MATRIX_OWNER_VALUE };
}

const MatrixTerminal = z.object({
  address: Terminal,
  labels: z.object({
    [HERDR_LABEL.owner]: z.literal(MATRIX_OWNER_VALUE),
    [HERDR_LABEL.workspace]: z.string().min(1).max(256),
    [HERDR_LABEL.tab]: z.string().min(1).max(256),
  }),
});
const TerminalList = z.object({ terminals: z.array(z.unknown()).max(1_000) });
const Channel = z.number().int().min(1).max(0xffff_ffff);
export const AttachResult = z.object({ channel: Channel, terminal: z.unknown() })
  .refine((result) => result.terminal !== undefined);
export const SubscriptionResult = TerminalList.extend({ channel: Channel, seq: z.number().int().nonnegative() });
export const CoreEvent = z.object({
  jsonrpc: z.literal("2.0"), method: z.literal("event"),
  params: z.object({ terminal: Terminal, seq: z.number().int().nonnegative(), type: z.string().min(1).max(64), data: z.unknown() }),
});

export function isMatrixTerminalFor(value: unknown, address?: string): boolean {
  const terminal = MatrixTerminal.safeParse(value);
  return terminal.success && (address === undefined || terminal.data.address === address);
}

export function matrixTerminals(value: unknown): unknown[] {
  return TerminalList.parse(value).terminals.filter((terminal) => isMatrixTerminalFor(terminal));
}

export function readDirectFrame(data: ArrayBuffer): HcFrame | null {
  const bytes = Buffer.from(data);
  if (bytes.length < 9 || bytes.readUInt32LE(5) !== bytes.length - 9) return null;
  return { channel: bytes.readUInt32LE(0), kind: bytes[4]!, payload: bytes.subarray(9) };
}

export function validViewerStreamFrame({ kind, payload }: HcFrame, events: boolean): boolean {
  if (kind === HC_FRAME.CREDIT) return payload.length === 4 && payload.readUInt32LE(0) > 0;
  if (kind === HC_FRAME.CLOSE) return payload.length === 0;
  if (events) return false;
  switch (kind) {
    case HC_FRAME.DATA: return payload.length > 0;
    case HC_FRAME.RESIZE: return payload.length === 4 && payload.readUInt16LE(0) > 0 && payload.readUInt16LE(2) > 0;
    case HC_FRAME.FOCUS: return payload.length === 1 && (payload[0] === 0 || payload[0] === 1);
    case HC_FRAME.FACTS: return payload.length <= 256 && Display.safeParse(JSON.parse(payload.toString("utf8"))).success;
    default: return false;
  }
}
