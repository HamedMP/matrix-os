import { useParams, useSearch } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

import { ComputerPage } from "../computers/computer-page";
import { useComputers } from "../computers/use-computers";
import { useWorld } from "../world";
import { answerLookQuestion, lookQuestionPending, subscribeLookQuestion, workspaceKeyOf } from "./actions";
import { LookCard } from "./look-picker";
import { useWorkspace } from "./store";
import { TerminalWorkspace } from "./workspace";

/**
 * A computer place shows its terminals when it has some, and its page otherwise. Choosing the
 * computer in the sidebar (any `view`) always shows the page; opening a tab shows the terminals.
 */
export const ComputerPlace = () => {
  const { computerId } = useParams({ from: "/computers/$computerId" });
  const { view } = useSearch({ from: "/computers/$computerId" });
  const world = useWorld();
  const key = workspaceKeyOf(computerId);
  const workspace = useWorkspace(key);
  const asking = useSyncExternalStore(subscribeLookQuestion, lookQuestionPending);
  const remote = useComputers().computers.some((entry) => entry.id === computerId);
  const computer = world.computers.find((candidate) => candidate.id === computerId);
  if (!computer) return null;
  if (view === undefined && (computer.isThisComputer || remote)) {
    if (workspace.tabs.length > 0) return <TerminalWorkspace workspaceKey={key} computer={computer} />;
    if (asking) return <LookCard onDone={() => answerLookQuestion(key)} />;
  }
  return <ComputerPage computer={computer} />;
};
