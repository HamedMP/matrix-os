import { CalendarDays, FilePlus, Folder, Sparkles } from "lucide-react";
import { useState } from "react";
import { useClient } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { shellContext } from "@/platform/shell-context";
import { Button, Composer, Icon } from "@matrix-os/studio-ui";
import { openAsk, openNote } from "./actions";
import { brainApi } from "./api";
import { localDate } from "./markdown";
import { useNewNote } from "./NewNoteDialog";
import { useBrain } from "./store";

/** Brain home (no tab open): ask first, then today's note, a new note, and the vault's folders. */
export function BrainHome() {
  const client = useClient();
  const [question, setQuestion] = useState("");
  const root = useBrain((state) => state.dirs[""]);
  const status = useBrain((state) => state.status);
  const toggle = useBrain((state) => state.toggle);
  const expanded = useBrain((state) => state.expanded);
  const folders = (root ?? []).filter((entry) => entry.kind === "folder");

  const today = async () => {
    try {
      openNote(shellContext(client), (await brainApi.daily(localDate())).path);
    } catch (error: unknown) {
      console.warn("[brain] today failed", error instanceof Error ? error.message : "unknown");
      notify({ id: "brain-today", tone: "error", title: "Today’s note didn’t open" });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-surface-base">
      <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6 px-6 pt-24 pb-10">
        <div className="flex flex-col gap-1">
          <h1 className="type-title text-text-primary">Your brain</h1>
          <span className="type-small text-text-muted">
            {status ? `${status.noteCount} ${status.noteCount === 1 ? "note" : "notes"} in ~/brain on ${status.computerName}` : "Notes in ~/brain on your computer"}
          </span>
        </div>
        <Composer value={question} onChange={setQuestion} onSend={() => { openAsk(shellContext(client), question.trim()); setQuestion(""); }} placeholder="Ask your brain anything" />
        <div className="flex gap-2">
          <Button variant="outline" icon={CalendarDays} onClick={() => void today()}>Today’s note</Button>
          <Button variant="outline" icon={FilePlus} onClick={() => useNewNote.getState().show("Inbox")}>New note</Button>
          <Button variant="ghost" icon={Sparkles} onClick={() => openAsk(shellContext(client))}>Ask</Button>
        </div>
        {folders.length ? (
          <div className="grid grid-cols-3 gap-2">
            {folders.map((folder) => (
              <button
                key={folder.path}
                type="button"
                aria-pressed={expanded.includes(folder.path)}
                onClick={() => { if (!expanded.includes(folder.path)) toggle(folder.path); }}
                className="flex items-center gap-2.5 rounded-lg border border-border-default px-3 py-2.5 text-left hover:bg-surface-hover"
              >
                <Icon icon={Folder} size={16} className="text-text-muted" />
                <span className="type-body min-w-0 flex-1 truncate text-text-primary">{folder.name}</span>
                <span className="type-caption text-text-faint">{folder.noteCount ?? 0}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
