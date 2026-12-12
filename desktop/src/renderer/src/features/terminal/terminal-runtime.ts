// Singleton attach manager wiring sockets to the connection profile.
// Single live attachment app-wide (lesson L4); buffers cached LRU for instant
// task switching (FR-022, SC-006).
import { AttachManager, type SocketControl } from "./attach-manager";
import { ShellSocket, type ShellSocketEvents } from "../../lib/shell-socket";
import { useConnection } from "../../stores/connection";

let manager: AttachManager | null = null;

type SocketFactory = (sessionName: string, events: ShellSocketEvents) => SocketControl;
const MAX_ALTERNATE_SOCKETS = 4;
const alternateSockets = new Map<string, SocketFactory>();

/** Adds sockets for one more session prefix; the returned function removes them. */
export function registerAlternateTerminalSockets(prefix: string, create: SocketFactory): () => void {
  if (!alternateSockets.has(prefix) && alternateSockets.size >= MAX_ALTERNATE_SOCKETS) throw new Error("Terminal socket kinds are full");
  alternateSockets.set(prefix, create);
  return () => { if (alternateSockets.get(prefix) === create) alternateSockets.delete(prefix); };
}

let localSockets: {
  prefix: string;
  create: SocketFactory;
  /** The source repaints the whole terminal on attach (herdr-core does). */
  repaintsOnAttach?: boolean;
} | null = null;

// How many mounted consumers registered the current factory (Studio's terminals and
// the Terminal window can both be mounted): it stays until the last one unregisters.
let alternateSocketUsers = 0;

/** Registers the local-terminal socket factory (`null` unregisters once). */
export function setAlternateTerminalSockets(factory: typeof localSockets): void {
  if (factory) {
    alternateSocketUsers = localSockets === factory ? alternateSocketUsers + 1 : 1;
    localSockets = factory;
    return;
  }
  alternateSocketUsers = Math.max(0, alternateSocketUsers - 1);
  if (alternateSocketUsers === 0) localSockets = null;
}

/** herdr-core repaints the whole terminal on attach: no saved screen is drawn under its paint. */
function repaintsOnAttach(sessionName: string): boolean {
  return localSockets?.repaintsOnAttach === true && sessionName.startsWith(localSockets.prefix);
}

function createSocket(sessionName: string, events: ShellSocketEvents, chatId?: string): SocketControl {
  if (localSockets && sessionName.startsWith(localSockets.prefix)) return localSockets.create(sessionName, events);
  for (const [prefix, create] of alternateSockets) {
    if (sessionName.startsWith(prefix)) return create(sessionName, events);
  }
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
export function createPaneAttachManager(paneSocket?: SocketFactory): AttachManager {
  return new AttachManager({ createSocket: paneSocket ?? createSocket, sharedBuffers: paneScreens, bufferCacheCap: PANE_SCREENS_CAP,
    repaintsOnAttach: paneSocket ? () => true : repaintsOnAttach });
}


export function resetAttachManager(): void {
  manager?.dispose();
  manager = null;
}
