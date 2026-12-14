import type { Turn } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { useState } from "react";
import { Confirm } from "./confirm";
import { useChatState } from "./live";
import { workspace } from "./workspace";

export function TurnCheckpoint({ turn }: { turn: Turn }) {
  const { session } = useChatState(turn.sessionId);
  const [confirm, setConfirm] = useState(false);
  const point = turn.checkpoint;
  if (!point || !session) return null;
  if (point.restored)
    return <p className="text-small text-muted-foreground">Files restored to the start of this turn.</p>;
  return confirm ? (
    <Confirm
      label="Restore files"
      cancel={() => setConfirm(false)}
      run={async () => {
        await workspace(session.computerId, {
          action: "restore",
          sessionId: session.id,
          turnId: turn.id,
          confirmed: true,
        });
      }}
    >
      <p>
        Restore these files to the start of the turn in {session.cwd}? This undoes all changes during the turn,
        including your edits and new files. The conversation stays.
      </p>
      <ul className="max-h-40 overflow-auto font-mono text-mono">
        {point.paths.map((path) => (
          <li className="wrap-anywhere" key={path}>
            {path}
          </li>
        ))}
      </ul>
    </Confirm>
  ) : (
    <div>
      <Button variant="ghost" onClick={() => setConfirm(true)}>
        Revert files ({point.paths.length}) ↵
      </Button>
    </div>
  );
}
