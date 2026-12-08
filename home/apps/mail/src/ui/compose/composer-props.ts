/**
 * The workspace passes the draft and store. The host bridge can be injected.
 */
import type { PickerFiles } from "../../compose/attachments";
import type { SignatureBridge } from "../../compose/signature";
import type { DraftState, MailAccountEntry, MailState, MailStore } from "../../model";

/** The parts of `window.MatrixOS` the composer uses. */
export interface ComposeBridge extends SignatureBridge {
  /** Absent when the host has no file access (the Attach button is then disabled). */
  files?: PickerFiles;
}

export interface ComposerProps {
  store: MailStore;
  state: MailState;
  draft: DraftState;
  entries: readonly MailAccountEntry[];
  onClose(): void;
  /** Defaults to `window.MatrixOS`. */
  bridge?: ComposeBridge;
  now?: () => number;
}

function isPickerFiles(value: unknown): value is PickerFiles {
  const files = value as Partial<Record<keyof PickerFiles, unknown>> | null;
  return typeof files === "object" && files !== null
    && typeof files.list === "function" && typeof files.stat === "function" && typeof files.read === "function";
}

/** The host bridge, reduced to what the composer uses. */
export function hostComposeBridge(): ComposeBridge | undefined {
  if (typeof window === "undefined") return undefined;
  const host = (window as unknown as { MatrixOS?: Record<string, unknown> }).MatrixOS;
  if (!host) return undefined;
  const readData = typeof host.readData === "function" ? (host.readData as SignatureBridge["readData"]) : undefined;
  const writeData = typeof host.writeData === "function" ? (host.writeData as SignatureBridge["writeData"]) : undefined;
  return {
    readData: readData && ((key) => readData.call(host, key)),
    writeData: writeData && ((key, value) => writeData.call(host, key, value)),
    files: isPickerFiles(host.files) ? host.files : undefined,
  };
}
