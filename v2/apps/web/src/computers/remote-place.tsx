import type { Computer } from "@mos/contracts";
import { useSyncExternalStore } from "react";

import { answerLookQuestion, lookQuestionPending, subscribeLookQuestion, workspaceKeyOf } from "../terminal/actions";
import { LookCard } from "../terminal/look-picker";
import { useWorkspace } from "../terminal/store";
import { TerminalWorkspace } from "../terminal/workspace";
import { RemoteOverview } from "./remote-overview";

export const RemotePlace = ({ computer }: { readonly computer: Computer }) => {
  const key = workspaceKeyOf(computer.id);
  const workspace = useWorkspace(key);
  const asking = useSyncExternalStore(subscribeLookQuestion, lookQuestionPending);
  if (workspace.tabs.length > 0) return <TerminalWorkspace workspaceKey={key} computer={computer} />;
  if (asking) return <LookCard onDone={() => answerLookQuestion(key)} />;
  return <RemoteOverview computer={computer} />;
};
