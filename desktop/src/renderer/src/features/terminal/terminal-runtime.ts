// Singleton attach manager wiring sockets to the connection profile.
// Single live attachment app-wide (lesson L4); buffers cached LRU for instant
// task switching (FR-022, SC-006).
import { AttachManager, type SocketControl } from "./attach-manager";
import { ShellSocket, type ShellSocketEvents, type ShellSocketOptions } from "../../lib/shell-socket";
import { useConnection } from "../../stores/connection";

let manager: AttachManager | null = null;

// The Terminal window registers a factory for terminals that are not gateway
// sockets (local ones). Sessions are matched by name prefix.
let alternateSockets: {
  prefix: string;
  create(sessionName: string, events: ShellSocketEvents): SocketControl;
  /** The source repaints the whole terminal on attach (herdr-core does). */
  repaintsOnAttach?: boolean;
} | null = null;

// How many mounted consumers registered the current factory (Studio's terminals and
// the Terminal window can both be mounted): it stays until the last one unregisters.
let alternateSocketUsers = 0;

/** Registers the local-terminal socket factory (`null` unregisters once). */
export function setAlternateTerminalSockets(factory: typeof alternateSockets): void {
  if (factory) {
    alternateSocketUsers = alternateSockets === factory ? alternateSocketUsers + 1 : 1;
    alternateSockets = factory;
    return;
  }
  alternateSocketUsers = Math.max(0, alternateSocketUsers - 1);
  if (alternateSocketUsers === 0) alternateSockets = null;
}

/** herdr-core repaints the whole terminal on attach: no saved screen is drawn under its paint. */
function repaintsOnAttach(sessionName: string): boolean {
  return alternateSockets?.repaintsOnAttach === true && sessionName.startsWith(alternateSockets.prefix);
}

function createSocket(sessionName: string, events: ShellSocketEvents, chatId?: string): SocketControl {
  if (alternateSockets && sessionName.startsWith(alternateSockets.prefix)) return alternateSockets.create(sessionName, events);
  const { platformHost, runtimeSlot } = useConnection.getState();
  return new ShellSocket({
    baseUrl: platformHost,
    sessionName,
    chatId,
    runtimeSlot,
    events,
  });
}

export function getAttachManager(): AttachManager {
  manager ??= new AttachManager({ createSocket, repaintsOnAttach });
  return manager;
}

// The panes' saved screens, kept past each pane so a finished terminal (which
// cannot be attached again) still shows its output when its tab comes back.
// Least recently used first out.
const PANE_SCREENS_CAP = 16;
const paneScreens = new Map<string, string>();

/**
 * A manager of its own for one pane of the Terminal window (spec 2706), so
 * every visible pane streams live. The window bounds how many exist (one per
 * pane, at most 16 per tab) and disposes each with its pane.
 */
export type ExactPaneAttachment = Pick<ShellSocketOptions, "baseUrl" | "runtimeSlot"> & {
  expectedIncarnation: string;
  current(): boolean;
};

export function createPaneAttachManager(exact?: ExactPaneAttachment): AttachManager {
  return new AttachManager({
    createSocket: exact ? (sessionName, events) => new ShellSocket({
      baseUrl: exact.baseUrl, runtimeSlot: exact.runtimeSlot, expectedIncarnation: exact.expectedIncarnation,
      isCurrent: exact.current, sessionName, events,
    }) : createSocket,
    sharedBuffers: paneScreens, bufferCacheCap: PANE_SCREENS_CAP, repaintsOnAttach,
  });
}


export function resetAttachManager(): void {
  manager?.dispose();
  manager = null;
}
