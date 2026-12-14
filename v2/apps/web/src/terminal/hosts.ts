import type { TerminalsPort } from "@mos/client";
import type { TerminalLook } from "./looks";
import { setPaneState } from "./runtime";
import { startSession } from "./sessions";
import { isPaneShortcut } from "./shortcuts";
import { subscribeWorkspaces, updatePane, workspaceOf, type Pane } from "./store";
import { XtermHost } from "./xterm-host";

type Mounted = {
  key: string;
  root: HTMLDivElement;
  terminals: TerminalsPort;
  host: XtermHost;
};

const hosts = new Map<string, Mounted>();

const release = (id: string, entry: Mounted) => {
  hosts.delete(id);
  entry.host.dispose();
  entry.root.remove();
  setPaneState(id, null);
};

subscribeWorkspaces(() => {
  for (const [id, entry] of hosts) {
    if (!workspaceOf(entry.key).panes[id]) release(id, entry);
  }
});

export const mountTerminal = (
  target: HTMLElement,
  terminals: TerminalsPort,
  look: TerminalLook,
  key: string,
  pane: Pane,
) => {
  const id = pane.id;
  const cached = hosts.get(id);
  if (cached && (cached.terminals !== terminals || cached.key !== key)) release(id, cached);
  let entry = hosts.get(id);
  if (!entry) {
    // Leave room for an entire split tab within the core's 32 attachments per link.
    const sameLink = [...hosts].filter(([, item]) => item.terminals === terminals);
    if (sameLink.length >= 32) {
      const oldest = sameLink.find(([, item]) => !item.root.isConnected);
      if (oldest) release(...oldest);
    }
    const root = document.createElement("div");
    root.className = "size-full";
    target.append(root);
    const host = new XtermHost(root, terminals, look, {
      onState: (next) => setPaneState(id, next),
      onTitle: (title) => updatePane(key, id, { title }),
      onCwd: (cwd) => updatePane(key, id, { cwd }),
      isAppShortcut: isPaneShortcut,
    });
    entry = { key, root, terminals, host };
    if (pane.sessionId) host.attach(pane.sessionId);
    else void host.start(pane.cwd, (input) => startSession(terminals, key, id, input));
  } else {
    hosts.delete(id);
    target.append(entry.root);
  }
  hosts.set(id, entry);
  const { root, host } = entry;
  return {
    host,
    unmount: () => {
      if (root.parentNode === target) root.remove();
    },
  };
};
