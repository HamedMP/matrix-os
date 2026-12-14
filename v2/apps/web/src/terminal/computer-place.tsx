import { useParams } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

import { RemotePlace } from "../computers/remote-place";
import { useComputers } from "../computers/use-computers";
import { ComputerOverview } from "../screens/computer-overview";
import { useWorld } from "../world";
import { answerLookQuestion, lookQuestionPending, subscribeLookQuestion, workspaceKeyOf } from "./actions";
import { LookCard } from "./look-picker";
import { useWorkspace } from "./store";
import { TerminalWorkspace } from "./workspace";

export const ComputerPlace = () => {
  const { computerId } = useParams({ from: "/computers/$computerId" });
  const world = useWorld();
  const key = workspaceKeyOf(computerId);
  const workspace = useWorkspace(key);
  const asking = useSyncExternalStore(subscribeLookQuestion, lookQuestionPending);
  const computer = world.computers.find((candidate) => candidate.id === computerId);
  const remote = useComputers().computers.some((entry) => entry.id === computerId);
  if (computer && remote) return <RemotePlace computer={computer} />;
  if (!computer?.isThisComputer) return <ComputerOverview />;
  if (workspace.tabs.length > 0) return <TerminalWorkspace workspaceKey={key} computer={computer} />;
  if (asking) return <LookCard onDone={() => answerLookQuestion(key)} />;
  return <ComputerOverview />;
};
