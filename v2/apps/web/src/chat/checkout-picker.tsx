import { Worktrees } from "./worktrees";
import { ChatError, hostChats } from "@mos/client/chat";
import { FolderPath } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { ContextChip } from "@mos/ui/components/chip-select";
import { TextField } from "@mos/ui/components/text-field";
import { Folder } from "lucide-react";
import { useState, useRef, useEffect } from "react";

import type { ChatFolder } from "./folder";

import { chatTab, setCheckout, useChatTab, type ChatTab } from "./tabs";

const ChooseCheckout = ({ tab, folder, close }: { tab: ChatTab; folder: ChatFolder; close: () => void }) => {
  const [trees, setTrees] = useState(false);
  const [path, setPath] = useState(tab.checkout?.path ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const choose = async () => {
    if (busy) return;
    const parsed = FolderPath.safeParse(path);
    if (!parsed.success || Array.from(path).some((char) => char.charCodeAt(0) < 32)) {
      setError("Enter an absolute path or a path starting with ~/.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const diff = await hostChats(tab.computerId).readDiff(parsed.data);
      if (!active.current) return;
      if (diff.kind !== "repo") {
        setError("Choose a folder tracked by Git.");
        return;
      }
      const current = chatTab(tab.id);
      if (
        current?.projectId !== tab.projectId ||
        current.computerId !== tab.computerId ||
        current.spaceId !== tab.spaceId
      )
        return;
      setCheckout(tab.id, { path: parsed.data, branch: diff.branch });
      close();
    } catch (cause) {
      if (!(cause instanceof ChatError)) throw cause;
      setError("Could not check the folder. Check the path and try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-1">
      {window.matrixDesktop && folder.path ? (
        <Button disabled={busy} variant="ghost" onClick={() => setTrees(!trees)}>
          {trees ? "Hide worktrees ↵" : "Choose or create worktree ↵"}
        </Button>
      ) : null}
      {trees ? (
        <Worktrees folder={folder} tab={tab} close={close} />
      ) : (
        <>
          <TextField
            autoFocus
            label="Existing Git checkout"
            placeholder="~/projects/my-worktree"
            value={path}
            maxLength={4096}
            onValueChange={(value) => {
              if (!busy) setPath(value);
            }}
            onKeyDown={(event) => {
              if (!busy && event.key === "Escape") close();
              if (event.key === "Enter" && !event.nativeEvent.isComposing) void choose();
            }}
          />
          {error ? (
            <span role="alert" className="text-small text-destructive">
              {error}
            </span>
          ) : null}
          <div className="flex flex-wrap gap-1">
            <Button disabled={busy} onClick={() => void choose()}>
              {busy ? "Checking…" : "Use folder ↵"}
            </Button>
            <Button disabled={busy} variant="ghost" onClick={close}>
              Cancel Esc
            </Button>
          </div>
        </>
      )}
    </div>
  );
};

type PickerProps = {
  draftKey: string;
  folder: ChatFolder;
  editing: boolean;
  setEditing: (value: boolean) => void;
  sending: boolean;
};
export const CheckoutPicker = ({ draftKey, folder, editing, setEditing, sending }: PickerProps) => {
  const tab = useChatTab(draftKey);
  if (!tab || tab.sessionId || sending)
    return <ContextChip icon={<Folder />} label={folder.label} title={folder.title} />;
  if (editing)
    return (
      <ChooseCheckout
        key={[tab.projectId, tab.spaceId, tab.computerId].join(":")}
        folder={folder}
        tab={tab}
        close={() => setEditing(false)}
      />
    );
  return (
    <div className="flex min-w-0 items-center gap-1">
      <ContextChip
        icon={<Folder />}
        label={folder.label}
        title={folder.title + " · Choose checkout ↵"}
        onClick={() => setEditing(true)}
      />
      {tab.checkout ? (
        <Button variant="ghost" onClick={() => setCheckout(tab.id, null)}>
          Reset ↵
        </Button>
      ) : null}
    </div>
  );
};
