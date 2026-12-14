import type { Computer, LibraryCommandInput, Project, Space } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { TextField } from "@mos/ui/components/text-field";
import { toast } from "@mos/ui/lib/toast";
import { Pencil } from "lucide-react";
import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { computersPort } from "../computers/use-computers";
import { useDispatch, useWorld } from "../world";
import { nameProblem, takenMessage } from "./edit-rules";

export type RenameTarget =
  | { readonly kind: "project"; readonly item: Project }
  | { readonly kind: "space"; readonly item: Space }
  | { readonly kind: "computer"; readonly item: Computer };

export const renameShortcut = "F2";

export const renameKey = (event: KeyboardEvent, start: () => void) => {
  if (event.key !== renameShortcut || event.repeat || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  start();
};

const useRename = (target: RenameTarget) => {
  const dispatch = useDispatch();
  const { item } = target;
  const update = async (name: string) => {
    if (
      target.kind === "computer" &&
      computersPort()
        .snapshot()
        .computers.some((computer) => computer.id === target.item.id)
    ) {
      await computersPort().update({ id: target.item.id, name });
      return true;
    }
    const command: LibraryCommandInput =
      target.kind === "project"
        ? { type: "updateProject", id: target.item.id, name }
        : target.kind === "space"
          ? { type: "updateSpace", id: target.item.id, name }
          : { type: "updateComputer", id: target.item.id, name };
    return dispatch(command).ok;
  };
  return async (name: string) => {
    if (name === item.name) return true;
    if (!(await update(name))) return false;
    const undo = async () => {
      try {
        if (await update(item.name)) return;
      } catch (error) {
        console.warn("library: could not undo rename", error);
      }
      toast({
        title: "Could not undo rename",
        tone: "failed",
        action: { label: "Retry", onSelect: () => void undo() },
      });
    };
    toast({
      id: `rename-${item.id}`,
      title: `Renamed to ${name}`,
      action: { label: "Undo", onSelect: () => void undo() },
    });
    return true;
  };
};

export const InlineRename = ({ target, onDone }: { readonly target: RenameTarget; readonly onDone: () => void }) => {
  const world = useWorld();
  const [name, setName] = useState(target.item.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const rename = useRename(target);
  const problem = nameProblem(name, target.kind === "project" ? world.projects : [], target.item.id);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || problem) return;
    setSaving(true);
    setError("");
    try {
      if (await rename(name.trim())) {
        onDone();
        return;
      }
    } catch (failure) {
      console.warn("library: could not rename place", failure);
    }
    setSaving(false);
    setError("Could not save the name. Press Enter to retry.");
  };
  return (
    <form
      onSubmit={(event) => void save(event)}
      className="relative min-w-0 flex-1"
      aria-busy={saving}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!saving) onDone();
      }}
    >
      <TextField
        label={`Rename ${target.item.name}`}
        hideLabel
        autoFocus
        value={name}
        maxLength={80}
        onValueChange={(next) => {
          if (saving) return;
          setName(next);
          setError("");
        }}
      />
      {saving || error || problem ? (
        <span
          role={saving ? "status" : "alert"}
          className="absolute top-full left-0 z-10 rounded-sm border border-border bg-popover p-1.5 text-caption text-popover-foreground"
        >
          {saving ? "Saving…" : error || (problem === "taken" ? takenMessage : "Enter a name.")}
        </span>
      ) : null}
    </form>
  );
};

export const PlaceName = ({ target }: { readonly target: RenameTarget }) => {
  const [editing, setEditing] = useState(false);
  const start = () => setEditing(true);
  const container = useRef<HTMLDivElement>(null);
  const finish = () => {
    setEditing(false);
    requestAnimationFrame(() => container.current?.querySelector("button")?.focus());
  };
  if (editing) return <InlineRename target={target} onDone={finish} />;
  return (
    <div ref={container} className="flex min-w-0 items-center gap-1.5" onKeyDown={(event) => renameKey(event, start)}>
      <h1 className="-ml-2 min-w-0 truncate text-title">
        <Button
          type="button"
          variant="ghost"
          onClick={start}
          title={`Rename · ${renameShortcut}`}
          aria-keyshortcuts={renameShortcut}
        >
          <span className="truncate text-title">{target.item.name}</span>
        </Button>
      </h1>
      <IconButton
        size="sm"
        label={`Rename ${target.kind === "space" ? "Space" : target.kind} · ${renameShortcut}`}
        icon={<Pencil />}
        onClick={start}
      />
    </div>
  );
};
