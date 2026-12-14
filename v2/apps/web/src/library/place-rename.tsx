import type { Computer, LibraryCommandInput, Project, Space } from "@mos/contracts";
import { IconButton } from "@mos/ui/components/icon-button";
import { toast } from "@mos/ui/lib/toast";
import { Pencil } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";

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

export const InlineRename = ({
  target,
  onDone,
  compact = false,
}: {
  readonly target: RenameTarget;
  readonly onDone: () => void;
  readonly compact?: boolean;
}) => {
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
    } catch (error) {
      console.warn("library: could not rename place", error);
    }
    setSaving(false);
    setError("Could not save the name. Press Enter to retry.");
  };
  return (
    <form
      onSubmit={(event) => void save(event)}
      className="relative min-w-0"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!saving) onDone();
      }}
    >
      <input
        aria-label={`Rename ${target.item.name}`}
        aria-invalid={Boolean(error || problem)}
        aria-busy={saving}
        title="Enter to save · Esc to cancel"
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        value={name}
        maxLength={80}
        readOnly={saving}
        onChange={(event) => {
          setName(event.target.value);
          setError("");
        }}
        className={`h-control w-full min-w-0 rounded-sm border border-input bg-card px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring ${compact ? "text-body" : "text-title"}`}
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
  if (editing) return <InlineRename target={target} onDone={() => setEditing(false)} />;
  return (
    <div className="flex min-w-0 items-center gap-2.5" onKeyDown={(event) => renameKey(event, start)}>
      <h1 className="min-w-0 truncate text-title">
        <button
          type="button"
          className="max-w-full truncate rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={start}
          title={`Rename · ${renameShortcut}`}
        >
          {target.item.name}
        </button>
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
