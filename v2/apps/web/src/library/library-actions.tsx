import { AlertDialog } from "@mos/ui/components/alert-dialog";
import type { Anchor } from "@mos/ui/components/sheet-popover";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { closePlace } from "../keyboard/places";
import { useDispatch, useWorld } from "../world";
import { EditSheet, type Editing, type EditTarget, type Placement } from "./edit-sheet";
import { removalFor, type DeleteTarget, type Removal } from "./removal";

export const useLibraryActions = () => {
  const world = useWorld();
  const dispatch = useDispatch();
  const router = useRouter();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);

  const edit = (target: EditTarget, anchor: Anchor, placement: Placement = {}) => {
    setEditing((current) => ({ target, anchor, placement, nonce: (current?.nonce ?? 0) + 1 }));
    setEditOpen(true);
  };

  const remove = (target: DeleteTarget) => {
    const next = removalFor(world, target);
    if (!next) return;
    setRemoval(next);
    setRemoveOpen(true);
  };

  const confirm = () => {
    if (!removal) return;
    const { target } = removal;
    const path = router.state.location.pathname;
    if (target.kind === "project") {
      closePlace(`project:${target.id}`);
      dispatch({ type: "deleteProject", id: target.id });
      if (path === `/projects/${target.id}`) void router.navigate({ to: "/projects" });
      return;
    }
    closePlace(`space:${target.id}`);
    dispatch({ type: "deleteSpace", id: target.id });
    if (path === `/spaces/${target.id}`) void router.navigate({ to: "/spaces" });
  };

  const ui = (
    <>
      <EditSheet editing={editing} open={editOpen} onOpenChange={setEditOpen} />
      <AlertDialog
        open={removeOpen && removal !== null}
        onOpenChange={setRemoveOpen}
        title={removal ? `Delete ${removal.name}?` : ""}
        description={removal?.consequence ?? ""}
        confirmLabel={removal?.target.kind === "space" ? "Delete Space" : "Delete project"}
        onConfirm={confirm}
      />
    </>
  );

  return { edit, remove, ui };
};
