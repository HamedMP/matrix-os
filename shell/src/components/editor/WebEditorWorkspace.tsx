"use client";

import { lazy, Suspense, useState, type CSSProperties } from "react";
import { EditorFileTabs } from "@matrix-os/ui";
import { FileCode2 } from "lucide-react";
import { WebFileTree } from "@/components/chat/WebChatFileTree";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { isDirtyEditorTab, useWebEditor, type WebEditorTab } from "./web-editor-store";

const CodeEditor = lazy(() => import("@/components/preview-window/CodeEditor").then(module => ({ default: module.CodeEditor })));

const tabColors = {
  "--editor-border": "var(--border)",
  "--editor-tab-bar": "var(--card)",
  "--editor-pad": "var(--background)",
  "--editor-text": "var(--foreground)",
  "--editor-muted": "var(--muted-foreground)",
  "--editor-accent": "var(--primary)",
  "--editor-hover": "var(--accent)",
} as CSSProperties;

type Confirmation = {
  path: string;
  kind: "close" | "reload" | "overwrite";
};

const confirmationCopy = {
  close: { title: "Discard unsaved changes?", action: "Discard", description: "Your changes to this file will be lost." },
  reload: { title: "Reload the file from disk?", action: "Reload", description: "Reloading replaces your unsaved changes with the current file." },
  overwrite: { title: "Overwrite the file on disk?", action: "Overwrite", description: "Saving your changes replaces the newer version on the selected computer." },
};

export function WebEditorWorkspace() {
  const scope = useWebEditor(state => state.scope);
  if (!scope) return null;
  return <EditorForAuthority key={scope.identity} identity={scope.identity} gatewayUrl={scope.gatewayUrl} />;
}

function EditorForAuthority({ identity, gatewayUrl }: { identity: string; gatewayUrl: string }) {
  const { tabs, activePath, error, selectFile, clearError } = useWebEditor();
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const copy = confirmation && confirmationCopy[confirmation.kind];

  function confirm() {
    if (!confirmation) return;
    const editor = useWebEditor.getState();
    const { path, kind } = confirmation;
    if (kind === "close") editor.closeFile(path);
    else if (kind === "reload") void editor.loadFile(path);
    else void editor.saveFile(path, { overwrite: true });
    setConfirmation(null);
  }

  return (
    <div className="ph-no-capture flex h-full min-h-0 bg-background" style={tabColors}>
      <h1 className="sr-only">Editor</h1>
      <aside aria-label="Editor files" className="flex w-[280px] max-w-[34%] shrink-0 flex-col border-r bg-card">
        <WebFileTree gatewayUrl={gatewayUrl} rootLabel="Matrix home" treeLabel="Matrix home files"
          selectedPath={activePath ?? undefined}
          onOpenFile={path => { void useWebEditor.getState().openFile(path, identity); }} />
      </aside>
      <section aria-label="Editor workspace" className="flex min-w-0 flex-1 flex-col"
        onKeyDown={event => {
          if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s" || !activePath) return;
          event.preventDefault();
          event.stopPropagation();
          void useWebEditor.getState().saveFile(activePath);
        }}>
        <EditorFileTabs
          tabs={tabs.map(tab => ({ path: tab.path, dirty: isDirtyEditorTab(tab), saving: tab.status === "saving" }))}
          activePath={activePath}
          onSelect={selectFile}
          onClose={path => {
            const tab = tabs.find(file => file.path === path);
            if (tab && isDirtyEditorTab(tab)) setConfirmation({ path, kind: "close" });
            else useWebEditor.getState().closeFile(path);
          }} />
        {error && <div role="alert" className="flex items-center justify-between border-b px-3 text-xs text-destructive">
          {error}<Button variant="ghost" size="sm" onClick={clearError}>Dismiss</Button>
        </div>}
        {tabs.length === 0 ? (
          <div className="grid flex-1 place-content-center justify-items-center gap-2 p-4 text-center text-sm text-muted-foreground">
            <FileCode2 size={28} aria-hidden />
            <p className="font-medium text-foreground">Choose a file to start editing.</p>
            <p>Changes save back to the selected computer.</p>
          </div>
        ) : tabs.map(tab => (
          <div key={tab.path} role="tabpanel" aria-label={tab.path} hidden={tab.path !== activePath}
            className={tab.path === activePath ? "flex min-h-0 flex-1 flex-col" : undefined}>
            <EditorDocumentPane tab={tab} onConfirm={setConfirmation} />
          </div>
        ))}
      </section>
      {copy && <Dialog open onOpenChange={open => { if (!open) setConfirmation(null); }}>
        <DialogContent showCloseButton={false} style={{ zIndex: SHELL_Z_INDEX.appDialog }}
          overlayStyle={{ zIndex: SHELL_Z_INDEX.appDialog }}>
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
            <DialogDescription>{copy.description}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
            <Button variant="destructive" onClick={confirm}>{copy.action}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </div>
  );
}

function EditorDocumentPane({ tab, onConfirm }: { tab: WebEditorTab; onConfirm(action: Confirmation): void }) {
  const { path, status, document, error } = tab;
  const name = path.split("/").at(-1) ?? path;
  const saving = status === "saving";
  const loading = status === "loading";

  return (
    <>
      {document && <div className="flex h-9 shrink-0 items-center gap-2 border-b px-3 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" title={path}>{path}</span>
        {status === "saved" && <span role="status">Saved</span>}
        <Button size="sm" variant="ghost" className="h-7" disabled={saving || loading || status === "conflict" || !isDirtyEditorTab(tab)}
          onClick={() => { void useWebEditor.getState().saveFile(path); }}>{saving ? "Saving…" : "Save"}</Button>
      </div>}
      {error && <p role="alert" className="border-b px-3 py-2 text-xs text-destructive">{error}</p>}
      {status === "conflict" && <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1 text-xs">
        <span role="status" className="mr-auto">This file changed on disk.</span>
        <Button size="sm" variant="outline" onClick={() => onConfirm({ path, kind: "reload" })}>Reload</Button>
        <Button size="sm" variant="destructive" disabled={!isDirtyEditorTab(tab)}
          onClick={() => onConfirm({ path, kind: "overwrite" })}>Overwrite</Button>
      </div>}
      {loading && <p role="status" className="p-3 text-sm text-muted-foreground">Loading file…</p>}
      {!document && status === "error" && <Button size="sm" variant="outline" className="m-3 self-start"
        onClick={() => { void useWebEditor.getState().loadFile(path); }}>Retry</Button>}
      {document && <div className="min-h-0 flex-1" hidden={loading}>
        <Suspense fallback={<p role="status" className="p-3 text-sm text-muted-foreground">Loading editor…</p>}>
          <CodeEditor filename={name} ariaLabel={"Edit " + name} content={document.content}
            onChange={(content, changes) => useWebEditor.getState().changeFile(path, content, changes)} />
        </Suspense>
      </div>}
    </>
  );
}
