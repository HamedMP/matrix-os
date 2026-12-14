import type { TerminalsPort } from "@mos/client";
import { toast } from "@mos/ui/lib/toast";
import { paneName } from "./facts";
import type { TerminalLook } from "./looks";
import { resumeFor } from "./agents";
import { setPaneState } from "./runtime";
import { startSession } from "./sessions";
import { isPaneShortcut } from "./shortcuts";
import { closePane, openTab, subscribeWorkspaces, updatePane, workspaceOf, type Pane } from "./store";
import { XtermHost } from "./xterm-host";

type Mounted = {
  key: string;
  root: HTMLDivElement;
  terminals: TerminalsPort;
  host: XtermHost;
  unsubscribe: () => void;
};

const hosts = new Map<string, Mounted>();

const release = (id: string, entry: Mounted) => {
  hosts.delete(id);
  entry.unsubscribe();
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
    let nextBell = 0;
    const host = new XtermHost(root, terminals, look, {
      onFile: (editor) => {
        const current = workspaceOf(key).panes[id];
        if (!current?.sessionId || workspaceOf(key).tabs.length >= 32) {
          toast({ title: "Can’t open another terminal", tone: "failed" });
          return;
        }
        const cwd = current.cwd ?? terminals.facts().find((item) => item.sessionId === current.sessionId)?.cwd ?? null;
        const term = host.terminal();
        void terminals
          .start({ cwd, editor, cols: term.cols, rows: term.rows, display: host.facts() })
          .then(async (sessionId) => {
            if (workspaceOf(key).tabs.length >= 32) {
              await terminals.end(sessionId);
              throw new Error("Too many tabs");
            }
            openTab(key, { id: "pane-" + crypto.randomUUID(), sessionId, cwd, title: editor.path.slice(-120) });
          })
          .catch((error: unknown) => {
            if (!(error instanceof Error)) throw error;
            toast({
              title: "Couldn’t open file in the terminal editor",
              body: "Check the path and $EDITOR on this computer.",
              tone: "failed",
            });
          });
      },
      onBell: () => {
        if (performance.now() < nextBell) return;
        nextBell = performance.now() + 2000;
        toast({
          id: "terminal-bell",
          title: "Terminal bell",
          body: paneName(workspaceOf(key).panes[id]),
          tone: "info",
          durationMs: 2000,
        });
      },
      onState: (next) => {
        if (next.kind === "ended" && next.end.reason === "exited" && workspaceOf(key).popup?.id === id)
          closePane(key, id, false);
        else setPaneState(id, next);
      },
      onTitle: (title) => updatePane(key, id, { title }),
      onCwd: (cwd) => updatePane(key, id, { cwd }),
      isAppShortcut: isPaneShortcut,
    });
    const remember = () => {
      const current = workspaceOf(key).panes[id];
      if (!current?.sessionId || current.sessionId.startsWith("ses_live-")) return;
      const facts = terminals.facts().find((item) => item.sessionId === current.sessionId);
      if (!facts) return;
      const agent = resumeFor(facts);
      if (agent || current.agent) updatePane(key, id, { agent, cwd: facts.cwd ?? current.cwd });
    };
    entry = { key, root, terminals, host, unsubscribe: terminals.subscribe(remember) };
    remember();
    if (pane.sessionId) host.attach(pane.sessionId);
    else
      void host.start(pane.cwd, (input) =>
        startSession(terminals, key, id, pane.agent ? { ...input, agent: pane.agent } : input),
      );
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
