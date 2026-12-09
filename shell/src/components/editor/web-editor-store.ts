import type { ChangeSet } from "@codemirror/state";
import { FilePathSchema } from "@matrix-os/contracts";
import { create } from "zustand";
import { getGatewayUrl } from "@/lib/gateway";
import { applyEditorChanges, editorFileErrorMessage, editorText, readEditorFile, writeEditorFile } from "./web-editor-file";

const MAX_EDITOR_TABS = 16;

interface EditorDocument {
  baseline: string;
  revision: string;
  body: string;
  savedContent: string;
  content: string;
}

export interface WebEditorTab {
  path: string;
  status: "loading" | "ready" | "saving" | "saved" | "conflict" | "error";
  document?: EditorDocument;
  error?: string;
}

export function isDirtyEditorTab(tab: WebEditorTab): boolean {
  return !!tab.document && tab.document.content !== tab.document.savedContent;
}

interface EditorScope {
  identity: string;
  gatewayUrl: string;
}

interface WebEditorState {
  scope: EditorScope | null;
  tabs: WebEditorTab[];
  activePath: string | null;
  error: string | null;
  setScope(identity: string | null, gatewayUrl: string): void;
  openFile(path: string, identity: string): Promise<void>;
  selectFile(path: string): void;
  loadFile(path: string): Promise<void>;
  changeFile(path: string, content: string, changes: ChangeSet): void;
  saveFile(path: string, options?: { overwrite: boolean }): Promise<void>;
  closeFile(path: string): void;
  clearError(): void;
}

export const useWebEditor = create<WebEditorState>()((set, get) => {
  // At most one request per open tab. Closing, evicting, or changing authority aborts it.
  const requests = new Map<string, AbortController>();

  function cancelRequest(path: string) {
    requests.get(path)?.abort();
    requests.delete(path);
  }

  function currentScope(): EditorScope | null {
    const scope = get().scope;
    return scope?.gatewayUrl === getGatewayUrl() ? scope : null;
  }

  function updateTab(path: string, update: (tab: WebEditorTab) => WebEditorTab) {
    set(state => ({ tabs: state.tabs.map(tab => tab.path === path ? update(tab) : tab) }));
  }

  return {
    scope: null,
    tabs: [],
    activePath: null,
    error: null,

    setScope(identity, gatewayUrl) {
      const current = get().scope;
      if (current?.identity === identity && current.gatewayUrl === gatewayUrl) return;
      for (const controller of requests.values()) controller.abort();
      requests.clear();
      set({ scope: identity === null ? null : { identity, gatewayUrl }, tabs: [], activePath: null, error: null });
    },

    async openFile(path, identity) {
      if (currentScope()?.identity !== identity) return;
      if (path !== path.trim() || path.includes("\\") || !FilePathSchema.safeParse(path).success) {
        set({ error: "That file path is outside Matrix home." });
        return;
      }
      const { tabs, activePath } = get();
      if (tabs.some(tab => tab.path === path)) {
        get().selectFile(path);
        return;
      }

      let remaining = tabs;
      if (tabs.length >= MAX_EDITOR_TABS) {
        const evicted = tabs.find(tab => tab.path !== activePath && !isDirtyEditorTab(tab) && tab.status !== "saving");
        if (!evicted) {
          set({ error: "Save or close a file before opening another editor tab." });
          return;
        }
        cancelRequest(evicted.path);
        remaining = tabs.filter(tab => tab !== evicted);
      }
      set({ tabs: [...remaining, { path, status: "loading" }], activePath: path, error: null });
      await get().loadFile(path);
    },

    selectFile(path) {
      if (get().tabs.some(tab => tab.path === path)) set({ activePath: path, error: null });
    },

    async loadFile(path) {
      const scope = currentScope();
      if (!scope || requests.has(path) || !get().tabs.some(tab => tab.path === path)) return;
      const controller = new AbortController();
      requests.set(path, controller);
      updateTab(path, tab => ({ ...tab, status: "loading", error: undefined }));
      try {
        const { body: baseline, revision } = await readEditorFile(path, scope.gatewayUrl, controller.signal);
        if (controller.signal.aborted || currentScope() !== scope) return;
        const content = editorText(baseline);
        updateTab(path, () => ({ path, status: "ready", document: { baseline, revision, body: baseline, savedContent: content, content } }));
      } catch (error: unknown) {
        if (controller.signal.aborted || currentScope() !== scope) return;
        const message = editorFileErrorMessage(error, "Could not open this file.");
        updateTab(path, tab => ({ ...tab, status: tab.status === "loading" && tab.document ? "conflict" : "error", error: message }));
      } finally {
        if (requests.get(path) === controller) requests.delete(path);
      }
    },

    changeFile(path, content, changes) {
      updateTab(path, tab => {
        if (!tab.document || tab.status === "loading" || content === tab.document.content) return tab;
        const { baseline, body, savedContent } = tab.document;
        return {
          ...tab,
          status: tab.status === "saved" ? "ready" : tab.status,
          document: {
            ...tab.document,
            content,
            body: content === savedContent ? baseline : applyEditorChanges(body, changes),
          },
        };
      });
    },

    async saveFile(path, options) {
      const scope = currentScope();
      const tab = get().tabs.find(file => file.path === path);
      if (!scope || !tab?.document || !isDirtyEditorTab(tab) || requests.has(path)) return;
      const overwrite = options?.overwrite === true && tab.status === "conflict";
      if (tab.status === "conflict" && !overwrite) return;

      const controller = new AbortController();
      requests.set(path, controller);
      updateTab(path, file => ({ ...file, status: "saving", error: undefined }));
      const { revision, body, content } = tab.document;
      try {
        if (editorText(body) !== content) throw new Error("EditorTextMismatch");
        const condition = overwrite ? { overwrite: true as const } : { revision };
        const writtenRevision = await writeEditorFile(path, scope.gatewayUrl, body, condition, controller.signal);
        if (controller.signal.aborted || currentScope() !== scope) return;
        updateTab(path, file => {
          const draft = file.document;
          if (!draft) return file;
          const saved = draft.content === content;
          return {
            path,
            status: saved ? "saved" : "ready",
            document: { baseline: body, revision: writtenRevision, body: saved ? body : draft.body, savedContent: content, content: draft.content },
          };
        });
      } catch (error: unknown) {
        if (controller.signal.aborted || currentScope() !== scope) return;
        if (error instanceof Error && error.message === "FileChanged") {
          updateTab(path, file => ({ ...file, status: "conflict" }));
          return;
        }
        const message = editorFileErrorMessage(error, "Could not save this file. Your changes are still here.");
        updateTab(path, file => ({ ...file, status: overwrite ? "conflict" : "error", error: message }));
      } finally {
        if (requests.get(path) === controller) requests.delete(path);
      }
    },

    closeFile(path) {
      const { tabs, activePath } = get();
      const index = tabs.findIndex(tab => tab.path === path);
      if (index < 0 || tabs[index].status === "saving") return;
      cancelRequest(path);
      const remaining = tabs.filter(tab => tab.path !== path);
      set({ tabs: remaining, activePath: activePath === path ? remaining[Math.max(0, index - 1)]?.path ?? null : activePath, error: null });
    },

    clearError: () => set({ error: null }),
  };
});
