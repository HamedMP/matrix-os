import { z } from "zod";

import { ComputerId } from "./ids.ts";
import {
  AttachTerminal,
  Cols,
  CoreStatus,
  DisplayFacts,
  Rows,
  TerminalEnd,
  TerminalFactsList,
  TerminalTitle,
} from "./terminal.ts";

export const maxInputBytes = 16 * 1024;

export const LinkState = z.enum(["connecting", "ready", "unavailable", "incompatible"]);
export type LinkState = z.infer<typeof LinkState>;

export const LinkStatus = z.strictObject({
  state: LinkState,
  computerId: ComputerId.nullable(),
  core: CoreStatus.nullable(),
});
export type LinkStatus = z.infer<typeof LinkStatus>;

const LiveId = z.string().regex(/^[a-zA-Z0-9]{1,64}$/);
const title = TerminalTitle.refine((value) => value.length <= 80);
export const LiveEdit = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("renameSpace"), spaceId: LiveId, title }),
  z.strictObject({ kind: z.literal("renameTab"), spaceId: LiveId, tabId: LiveId, title }),
  z.strictObject({ kind: z.literal("newTab"), spaceId: LiveId }),
]);
export type LiveEdit = z.infer<typeof LiveEdit>;

export const LiveEdited = z.strictObject({
  address: z
    .string()
    .regex(/^t[a-z0-9]{1,12}$/)
    .nullable(),
  labelsPending: z.boolean(),
});
export type LiveEdited = z.infer<typeof LiveEdited>;

export const ControlMethod = z.enum([
  "agents.list",
  "live.edit",
  "terminals.start",
  "terminals.image",
  "terminals.rename",
  "terminals.end",
  "layout.read",
  "layout.write",
]);
export type ControlMethod = z.infer<typeof ControlMethod>;

export const ControlRequest = z.strictObject({
  id: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
  method: ControlMethod,
  params: z.record(z.string(), z.unknown()),
});
export type ControlRequest = z.infer<typeof ControlRequest>;

export const ControlMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("status"), status: LinkStatus }),
  z.strictObject({ kind: z.literal("facts"), facts: TerminalFactsList }),
  z.strictObject({ kind: z.literal("reply"), id: z.int(), result: z.unknown() }),
  z.strictObject({
    kind: z.literal("error"),
    id: z.int(),
    code: z.int(),
    message: z.string().max(200),
  }),
]);
export type ControlMessage = z.infer<typeof ControlMessage>;

export const AttachRequest = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("attach"), params: AttachTerminal }),
  z.strictObject({
    kind: z.literal("input"),
    data: z.instanceof(Uint8Array).refine((data) => data.byteLength > 0 && data.byteLength <= maxInputBytes),
  }),
  z.strictObject({ kind: z.literal("credit"), bytes: z.int().min(1).max(0xffff_ffff) }),
  z.strictObject({ kind: z.literal("resize"), cols: Cols, rows: Rows }),
  z.strictObject({ kind: z.literal("focus"), focused: z.boolean() }),
  z.strictObject({ kind: z.literal("facts"), display: DisplayFacts }),
  z.strictObject({ kind: z.literal("detach") }),
]);
export type AttachRequest = z.infer<typeof AttachRequest>;

export const AttachFailure = z.enum(["not-found", "unavailable", "busy"]);
export type AttachFailure = z.infer<typeof AttachFailure>;

export const AttachMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("attached") }),
  z.strictObject({ kind: z.literal("data"), data: z.instanceof(Uint8Array) }),
  z.strictObject({ kind: z.literal("end"), end: TerminalEnd }),
  z.strictObject({ kind: z.literal("failed"), reason: AttachFailure }),
]);
export type AttachMessage = z.infer<typeof AttachMessage>;

export const PortRole = z.enum(["control", "attach"]);
export type PortRole = z.infer<typeof PortRole>;

export const PortRequest = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{8,64}$/),
  role: PortRole,
});
export type PortRequest = z.infer<typeof PortRequest>;

export const terminalPortMessage = "mos:terminal-port";
