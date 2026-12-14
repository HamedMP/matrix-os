import { Button } from "@mos/ui/components/button";
import { SquareTerminal } from "lucide-react";
import { useSyncExternalStore } from "react";

import { useWorld } from "../world";
import {
  answerLookQuestion,
  askLookQuestion,
  lookQuestionPending,
  subscribeLookQuestion,
  thisComputer,
  workspaceKeyOf,
} from "./actions";
import { LookCard } from "./look-picker";
import { lookPreference } from "./looks";
import { openTab, useWorkspace } from "./store";
import { TerminalWorkspace } from "./workspace";

export const TerminalApp = () => {
  const world = useWorld();
  const computer = thisComputer(world);
  const key = computer ? workspaceKeyOf(computer.id) : "";
  const workspace = useWorkspace(key);
  const asking = useSyncExternalStore(subscribeLookQuestion, lookQuestionPending);
  if (!computer) return null;
  if (workspace.tabs.length > 0) return <TerminalWorkspace workspaceKey={key} computer={computer} />;
  if (asking) return <LookCard onDone={() => answerLookQuestion(key)} />;
  return (
    <div className="flex size-full flex-col items-center justify-center gap-2 px-6 text-center">
      <SquareTerminal className="size-6 text-muted-foreground" aria-hidden="true" />
      <h2 className="text-heading text-balance">No terminals open</h2>
      <p className="max-w-64 text-muted-foreground">
        Terminals run on {computer.name} and keep running when you close this window.
      </p>
      <Button
        variant="primary"
        size="md"
        onClick={() => {
          if (lookPreference().chosen) openTab(key);
          else askLookQuestion();
        }}
      >
        New terminal
      </Button>
    </div>
  );
};
