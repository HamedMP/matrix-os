import { SHELL_ATTACH_LIVE_TAIL_FROM_SEQ } from "@finnaai/matrix/shell-protocol";
import type { ShellClientClass, TerminalSize } from "./sizing.js";

export { SHELL_ATTACH_LIVE_TAIL_FROM_SEQ };

export interface ShellWsSocket {
  send(data: string): void;
  close?: () => void;
  /** Backpressure signal; Hono WSContext exposes it on the raw socket. */
  bufferedAmount?: number;
  raw?: { bufferedAmount?: number };
}

export interface ShellWsOpenOptions {
  ws: ShellWsSocket;
  session: string;
  fromSeq?: number;
  /** Sizing class (spec 107 FR-007): absent = legacy (pre-upgrade client). */
  clientClass?: Exclude<ShellClientClass, "legacy">;
  declaredSize?: TerminalSize;
  exclusiveLease?: boolean;
  /** Reauthorizes every legacy input/resize under the caller's project fence. */
  withMutationAdmission?: (operation: () => Promise<void>) => Promise<void>;
}

export interface ShellWsSession {
  onMessage(raw: string): void;
  onClose(): void;
}

export function shellWsMessageDataToString(data: unknown): string | null {
  if (typeof data === "string") {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString("utf8");
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return null;
}
